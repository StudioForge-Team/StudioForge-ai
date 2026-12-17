"""Huge prompt-head training with a cached 3D backbone (low compute).

The U-Net is the expensive part of training: one full 32³ step takes about 0.5 s on a
typical CPU, and almost all of that time is spent inside the 3D decoder. The prompt-only
route in the app adds a small residual head (``text_coarse``) to the frozen decoder output.
That decoder output depends only on the prompt and the frozen U-Net weights, so it can be
computed once and cached. Training the 197k-parameter head against the cached full-resolution
logits costs a few milliseconds per step instead of half a second, which buys over 100,000
head steps in the time of a few thousand full U-Net steps.

A tiny frozen-decoder feature teacher runs first, with no decoder backprop:

0. Feature teacher: the frozen image encoder produces a condition delta (256 values) and a
   spatial delta (4x4x64 values) for every training scene. Two small prompt MLPs learn to
   predict those image features from the frozen 256-wide text feature alone, by regression.
   At text-only inference the predicted deltas are added to the zero-image branch, giving the
   frozen decoder image-shaped guidance without touching the image reference path. Training
   these 460k parameters takes under a minute on a typical CPU.
1. Coarse storm: cache the frozen 256-wide text features for the full caption plus short,
   clipped and lightly noised prompt variants. Train the head on 8³ occupancy targets for
   many steps at hundreds of steps per second. This teaches robust wording before the
   expensive objective is involved.
2. Cached full-resolution refine: cache the frozen decoder's 32³ text-only logits once
   (float16 memmap), then train the same head against the U-Net's text-only objective:
   ``base_logits + coarse_scale * upsample(head(features))``. New passes default to 0.9;
   resumed checkpoints keep their saved scale. `train_anywhere.Tokeniser` mirrors the
   app's TypeScript tokenise() exactly, so these are the tokens the app feeds the model.
   The reference-image path is unchanged by construction because the residual and the
   feature-teacher deltas are applied only when no silhouette is supplied (the deltas are
   gated off whenever the input image is non-zero).

The held-out split is the same identity-based split used by ``train_unet.py`` and
``eval_text_iou.py`` (seed from the checkpoint, 5%, cap 512). The validation scenes are
never used for gradients. The resulting checkpoint records the selected lineage steps,
steps run, and steps spent in each cached stage separately.

    python trainer/train_text_prior.py \
        --checkpoint build/bundle/trainer/own-unet.pt \
        --cache build/bundle/trainer/scenes_cache.npz \
        --out build/turbo/own-unet.pt \
        --export-json build/turbo/own-model.json \
        --coarse-steps 200000 --steps 20000

Use ``--coarse-steps 0 --steps 0`` to evaluate/write a checkpoint without training; the
feature teacher defaults to 0 epochs in that mode unless ``--feature-epochs`` is given.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import shutil
import sys
import time

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import train_anywhere as data  # noqa: E402
from train_unet import (  # noqa: E402
    COARSE_SCALE_MAX,
    COARSE_SCALE_MIN,
    DEFAULT_COARSE_SCALE,
    LEGACY_COARSE_SCALE,
    SpatialModel,
    build_dataset,
    coarse_occupancy_loss,
    occupancy_loss,
    saved_coarse_scale,
    stable_validation_split,
    use_channels_last_3d,
    valid_coarse_scale,
)

CACHE_VERSION = 2
TOKENISER_VERSION = 2  # 2 = subword order and fill match electron/ownVoxelModel.ts
MODEL_REVISION = 6  # 6 = aligned tokeniser + frozen-decoder feature-teacher protocol


def batch_tokens(tokeniser, texts, indices) -> torch.Tensor:
    rows = []
    for index in indices:
        tokens = tokeniser.encode(texts[int(index)])[:16]
        rows.append(tokens + [0] * (16 - len(tokens)))
    return torch.tensor(rows, dtype=torch.long)


def text_features(model: SpatialModel, tokens: torch.Tensor) -> torch.Tensor:
    """The exact 256-wide prompt vector the frozen text tower feeds to text_coarse."""
    mask = tokens.ne(0)
    embedded = model.embedding(tokens)
    scores = model.attention(embedded).squeeze(-1).masked_fill(~mask, -1e4)
    weights = torch.softmax(scores, dim=1) * mask.float()
    weights = weights / weights.sum(1, keepdim=True).clamp(min=1)
    pooled = (embedded * weights.unsqueeze(-1)).sum(1)
    return model.text(pooled)


def per_scene_iou(logits: torch.Tensor, truth: torch.Tensor) -> torch.Tensor:
    predicted = torch.sigmoid(logits) > 0.5
    target = truth > 0.5
    intersection = (predicted & target).sum((1, 2, 3, 4)).float()
    union = (predicted | target).sum((1, 2, 3, 4)).float()
    return intersection / union.clamp(min=1)


def iou_at_half(logits: torch.Tensor, truth: torch.Tensor) -> float:
    return float(per_scene_iou(logits, truth).mean())


def variant_prompts(text: str, rng: np.random.Generator) -> list[str]:
    """Full caption plus the wording a user is likely to type for the same scene."""
    value = " ".join(str(text).split())
    words = value.split()
    options = [value] + data.short_prompts(value)
    clip = " ".join(words[:5]).strip(" .,;:-–—")
    if clip:
        options.append(clip)
    if len(words) > 2:
        for _ in range(2):
            kept = [word for word in words if rng.random() > 0.15]
            noised = " ".join(kept).strip(" .,;:-–—")
            if noised:
                options.append(noised)
    seen: set[str] = set()
    cleaned: list[str] = []
    for option in options:
        key = option.lower()
        if option and key not in seen:
            seen.add(key)
            cleaned.append(option)
    return cleaned[:8]


def build_variant_bank(model: SpatialModel, tokeniser, texts, seed: int):
    """Cache prompt-variant features and per-scene ranges for the coarse stage."""
    rng = np.random.default_rng(seed + 991)
    chunks: list[np.ndarray] = []
    starts = np.zeros(len(texts), dtype=np.int64)
    counts = np.zeros(len(texts), dtype=np.int64)
    total = 0
    with torch.no_grad():
        for index, text in enumerate(texts):
            options = variant_prompts(text, rng)
            rows = []
            for value in options:
                tokens = tokeniser.encode(value)[:16]
                rows.append(tokens + [0] * (16 - len(tokens)))
            starts[index] = total
            counts[index] = len(options)
            feats = text_features(model, torch.tensor(rows, dtype=torch.long))
            chunks.append(feats.numpy().astype(np.float16))
            total += len(options)
    bank = torch.from_numpy(np.concatenate(chunks, axis=0).astype(np.float32))
    return bank, starts, counts


def make_head(hidden: int, coarse_side: int) -> nn.Sequential:
    return nn.Sequential(nn.Linear(256, hidden), nn.SiLU(), nn.Linear(hidden, coarse_side ** 3))


def head_state_from_checkpoint(payload: dict) -> dict:
    state = {name[len("text_coarse."):]: tensor.detach().cpu().clone()
             for name, tensor in payload["model"].items() if name.startswith("text_coarse.")}
    if not state:
        raise SystemExit("checkpoint has no text_coarse head to train")
    return state


def load_head_file(path: str) -> dict:
    payload = torch.load(path, map_location="cpu", weights_only=False)
    if isinstance(payload, dict) and "head" in payload:
        return {key: value.detach().cpu().clone() for key, value in payload["head"].items()}
    return {key: value.detach().cpu().clone() for key, value in payload.items()}


def shuffled_batches(rng: np.random.Generator, indices: np.ndarray, batch: int):
    """Endless batches without replacement inside each shuffled epoch."""
    pool = np.asarray(indices, dtype=np.int64).copy()
    while True:
        rng.shuffle(pool)
        usable = len(pool) - (len(pool) % batch)
        for start in range(0, usable, batch):
            yield pool[start:start + batch]


def model_cache_key(state: dict, grid: int, cache_file: str, frame: str) -> str:
    """Cache key from the frozen backbone and feature-teacher weights (not text_coarse)."""
    digest = hashlib.sha256()
    digest.update(f"v{CACHE_VERSION}:tok{TOKENISER_VERSION}:g{grid}:f{frame}:".encode("ascii"))
    for name in sorted(state):
        if name.startswith("text_coarse."):
            continue
        tensor = state[name].detach().cpu().contiguous()
        digest.update(name.encode("utf8"))
        digest.update(str(tuple(tensor.shape)).encode("ascii"))
        digest.update(tensor.numpy().tobytes())
    stat = os.stat(cache_file)
    digest.update(f"{os.path.abspath(cache_file)}:{stat.st_size}:{stat.st_mtime_ns}".encode("utf8"))
    return digest.hexdigest()[:24]


def load_or_build_cache(work: str, model: SpatialModel, tokeniser, texts, grid: int,
                        cache_file: str, key: str):
    """Cache frozen text features and zero-image base logits, one forward pass for all scenes."""
    os.makedirs(work, exist_ok=True)
    meta_path = os.path.join(work, "meta.json")
    feat_path = os.path.join(work, "text_feat.npy")
    logit_path = os.path.join(work, "base_text_logits.npy")
    expected_shape = (len(texts), grid ** 3)
    if os.path.exists(meta_path) and os.path.exists(feat_path) and os.path.exists(logit_path):
        try:
            with open(meta_path, encoding="utf8") as handle:
                meta = json.load(handle)
            logits = np.load(logit_path, mmap_mode="r")
            feats = np.load(feat_path)
            if (meta.get("key") == key and meta.get("grid") == grid
                    and meta.get("count") == len(texts)
                    and tuple(logits.shape) == expected_shape
                    and tuple(feats.shape) == (len(texts), 256)):
                print(f"reusing cached backbone logits in {work}", flush=True)
                return feats, logits, True
        except (OSError, ValueError, KeyError):
            pass

    for path in (meta_path, feat_path, logit_path):
        try:
            os.remove(path)
        except OSError:
            pass
    features = np.zeros((len(texts), 256), dtype=np.float16)
    tmp_logits = logit_path + ".tmp"
    logits_mm = np.lib.format.open_memmap(
        tmp_logits, mode="w+", dtype=np.float16, shape=expected_shape,
    )
    batch = 64
    model.eval()
    started = time.time()
    with torch.no_grad():
        for start in range(0, len(texts), batch):
            indices = np.arange(start, min(len(texts), start + batch))
            tokens = batch_tokens(tokeniser, texts, indices)
            features[indices] = text_features(model, tokens).numpy().astype(np.float16)
            image = torch.zeros(len(indices), 3, grid, grid).contiguous(memory_format=torch.channels_last)
            logits, _ = model(tokens, image, apply_coarse=False, apply_feature=True)
            logits_mm[indices] = logits.reshape(len(indices), -1).numpy().astype(np.float16)
            if (start // batch) % 32 == 0:
                rate = (start + len(indices)) / max(1e-6, time.time() - started)
                print(f"  cache {start + len(indices):,}/{len(texts):,} scenes ({rate:.0f}/s)", flush=True)
    logits_mm.flush()
    del logits_mm
    os.replace(tmp_logits, logit_path)
    np.save(feat_path + ".tmp.npy", features)
    os.replace(feat_path + ".tmp.npy", feat_path)
    with open(meta_path + ".tmp", "w", encoding="utf8") as handle:
        json.dump({
            "version": CACHE_VERSION, "key": key, "grid": grid, "count": len(texts),
            "bytes": os.path.getsize(logit_path), "built": time.time(),
        }, handle)
    os.replace(meta_path + ".tmp", meta_path)
    print(f"cached backbone logits in {time.time() - started:.1f}s · "
          f"{os.path.getsize(logit_path) / 1e6:.0f} MB", flush=True)
    return features, np.load(logit_path, mmap_mode="r"), False


def coarse_eval(head, model, tokeniser, texts, coarse_all, val_indices, grid: int,
                mode: str) -> float:
    head.eval()
    scores: list[float] = []
    with torch.no_grad():
        for start in range(0, len(val_indices), 64):
            ids = val_indices[start:start + 64]
            rows = []
            for index in ids:
                value = texts[int(index)]
                if mode == "short":
                    options = data.short_prompts(value)
                    value = options[-1] if options else value
                tokens = tokeniser.encode(value)[:16]
                rows.append(tokens + [0] * (16 - len(tokens)))
            feat = text_features(model, torch.tensor(rows, dtype=torch.long))
            logits = head(feat).reshape(-1, 1, grid // 4, grid // 4, grid // 4)
            scores.append(iou_at_half(logits, coarse_all[ids]))
    head.train()
    return float(np.mean(scores)) if scores else 0.0


def cached_eval(head, val_feat, val_base, val_truth, grid: int, coarse_side: int,
                coarse_scale: float) -> tuple[float, float]:
    head.eval()
    text_scores: list[float] = []
    coarse_scores: list[float] = []
    with torch.no_grad():
        for start in range(0, len(val_feat), 16):
            end = min(len(val_feat), start + 16)
            coarse = head(val_feat[start:end]).reshape(-1, 1, coarse_side, coarse_side, coarse_side)
            truth = val_truth[start:end]
            final = val_base[start:end] + coarse_scale * F.interpolate(coarse, size=grid, mode="nearest")
            text_scores.append(float(per_scene_iou(final, truth).mean()))
            coarse_scores.append(iou_at_half(coarse, F.max_pool3d(truth, 4)))
    head.train()
    return float(np.mean(text_scores)), float(np.mean(coarse_scores))


def full_model_eval(model: SpatialModel, tokeniser, occupancy, texts, val_indices,
                    grid: int) -> tuple[float, float]:
    """Official held-out text-only and image+text IoU, batch 16, exactly as train_unet.py."""
    model.eval()
    text_scores: list[float] = []
    image_scores: list[float] = []
    with torch.no_grad():
        for start in range(0, len(val_indices), 16):
            ids = val_indices[start:start + 16]
            tokens = batch_tokens(tokeniser, texts, ids)
            truth = torch.from_numpy(
                occupancy[ids].astype(np.float32)
            ).reshape(-1, 1, grid, grid, grid)
            image = torch.from_numpy(np.stack([
                data.image_input(occupancy[int(i)], grid, 3) for i in ids
            ]).astype(np.float32)).reshape(-1, 3, grid, grid)
            for use_image, store in ((False, text_scores), (True, image_scores)):
                logits, _ = model(
                    tokens, image if use_image else torch.zeros_like(image),
                    apply_coarse=not use_image,
                )
                store.append(float(per_scene_iou(logits, truth).mean()))
    model.train()
    return float(np.mean(text_scores)), float(np.mean(image_scores))


def cosine_lr(base_lr: float, step: int, steps: int, warmup: int, floor_ratio: float) -> float:
    if steps <= 0:
        return base_lr
    if step < warmup:
        return base_lr * (step + 1) / max(1, warmup)
    progress = min(1.0, (step - warmup) / max(1, steps - warmup))
    return base_lr * (floor_ratio + (1.0 - floor_ratio) * 0.5 * (1.0 + math.cos(math.pi * progress)))


def set_head_state(state: dict, head_state: dict) -> None:
    for key, value in head_state.items():
        state[f"text_coarse.{key}"] = value.detach().cpu().clone()


def zero_head_optimiser_state(checkpoint: dict, model: SpatialModel) -> None:
    """The cached head was trained with another optimiser; start its moments clean."""
    optimiser = checkpoint.get("optimiser")
    if not isinstance(optimiser, dict) or not isinstance(optimiser.get("state"), dict):
        return
    for position, (name, _parameter) in enumerate(model.named_parameters()):
        if not name.startswith("text_coarse."):
            continue
        moments = optimiser["state"].get(position)
        if isinstance(moments, dict):
            for key in ("exp_avg", "exp_avg_sq"):
                if torch.is_tensor(moments.get(key)):
                    moments[key] = torch.zeros_like(moments[key])


def fit_feature_head(x: torch.Tensor, y: torch.Tensor, x_val: torch.Tensor, y_val: torch.Tensor,
                     hidden: int, epochs: int, seed: int) -> tuple[nn.Sequential, float]:
    """Train one prompt MLP to regress frozen image-branch features; fold standardization in."""
    torch.manual_seed(seed)
    net = nn.Sequential(nn.Linear(x.shape[1], hidden), nn.SiLU(), nn.Linear(hidden, y.shape[1]))
    mean = y.mean(0)
    std = y.std(0) + 1e-5
    target = (y - mean) / std
    optimiser = torch.optim.AdamW(net.parameters(), lr=1e-3, weight_decay=1e-4)
    batch = 64
    steps_per_epoch = (len(x) + batch - 1) // batch
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimiser, T_max=max(1, epochs * steps_per_epoch))
    generator = torch.Generator().manual_seed(seed)
    for _epoch in range(epochs):
        net.train()
        order = torch.randperm(len(x), generator=generator)
        for start in range(0, len(x), batch):
            ids = order[start:start + batch]
            optimiser.zero_grad(set_to_none=True)
            loss = F.mse_loss(net(x[ids]), target[ids])
            loss.backward()
            optimiser.step()
            scheduler.step()
    # Fold output standardization into the last layer so app inference is a plain MLP.
    last = net[-1]
    with torch.no_grad():
        last.weight.mul_(std[:, None])
        last.bias.mul_(std).add_(mean)
    net.eval()
    with torch.no_grad():
        val_mse = float(F.mse_loss(net(x_val), y_val))
    return net, val_mse


def learn_feature_heads(model: SpatialModel, tokeniser, occupancy, texts, train_indices, val_indices,
                        grid: int, epochs: int) -> tuple[dict, float]:
    """Fit the two prompt MLPs against the frozen image encoder (no 3D decoder gradients)."""
    if grid != 32:
        print("feature teacher: skipped (defined for the 32³ layout only)", flush=True)
        return {}, 0.0
    if epochs <= 0:
        return {}, 0.0
    started = time.time()
    model.eval()
    for parameter in model.parameters():
        parameter.requires_grad_(False)
    side = grid // 8
    feature_rows = np.zeros((len(texts), model.condition_width), dtype=np.float32)
    cond_rows = np.zeros((len(texts), model.condition_width), dtype=np.float32)
    spatial_rows = np.zeros((len(texts), 64 * side * side), dtype=np.float32)
    zeros = torch.zeros(1, 3, grid, grid)
    with torch.no_grad():
        z16 = model.image[:3](zeros)
        z8 = model.image[3:6](z16)
        zfeat = model.image[6:](z8)
        cond_zero = model.image_projection(zfeat.mean((2, 3)))
        spatial_zero = model.image_spatial(zfeat)
        batch = 64
        for start in range(0, len(texts), batch):
            end = min(len(texts), start + batch)
            ids = np.arange(start, end)
            tokens = batch_tokens(tokeniser, texts, ids)
            feature_rows[ids] = text_features(model, tokens).numpy()
            raw = torch.from_numpy(np.stack([
                data.image_input(occupancy[int(i)], grid, 3) for i in ids
            ]).astype(np.float32)).reshape(-1, 3, grid, grid)
            img16 = model.image[:3](raw)
            img8 = model.image[3:6](img16)
            feat = model.image[6:](img8)
            cond_rows[ids] = (model.image_projection(feat.mean((2, 3))) - cond_zero).numpy()
            spatial_rows[ids] = (model.image_spatial(feat) - spatial_zero).numpy().reshape(-1, 64 * side * side)
    train_ids = np.asarray(train_indices, dtype=np.int64)
    val_ids = np.asarray(val_indices, dtype=np.int64)
    x_train = torch.from_numpy(feature_rows[train_ids])
    x_val = torch.from_numpy(feature_rows[val_ids])
    cond_net, cond_mse = fit_feature_head(
        x_train, torch.from_numpy(cond_rows[train_ids]),
        x_val, torch.from_numpy(cond_rows[val_ids]), 256, epochs, 43,
    )
    spatial_net, spatial_mse = fit_feature_head(
        x_train, torch.from_numpy(spatial_rows[train_ids]),
        x_val, torch.from_numpy(spatial_rows[val_ids]), 256, epochs, 44,
    )
    model.enable_text_feat()
    model.text_feat.cond.load_state_dict(cond_net.state_dict())
    model.text_feat.spatial.load_state_dict(spatial_net.state_dict())
    model.text_feat.requires_grad_(False)
    model.eval()
    seconds = time.time() - started
    metrics = {"valCondMse": round(cond_mse, 4), "valSpatialMse": round(spatial_mse, 4)}
    print(f"feature teacher · {epochs} epochs · cond feature mse {cond_mse:.4f} · "
          f"spatial feature mse {spatial_mse:.4f} · {seconds:.1f}s", flush=True)
    return metrics, seconds


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--checkpoint", default=os.path.join(
        os.environ.get("LOCALAPPDATA", "."), "StudioForge", "trainer", "own-unet.pt"))
    parser.add_argument("--cache", default=os.path.join(
        os.environ.get("LOCALAPPDATA", "."), "StudioForge", "trainer", "scenes_cache.npz"))
    parser.add_argument("--out", default="build/candidate-head.pt")
    parser.add_argument("--export-json", default="", help="also export an installable app model")
    parser.add_argument("--vocab", default="", help="606-word vocab JSON for the export")
    parser.add_argument("--coarse-steps", type=int, default=40000,
                        help="stage 1 steps on cached text features and 8³ targets")
    parser.add_argument("--steps", type=int, default=12000,
                        help="stage 2 steps on cached full-resolution decoder logits")
    parser.add_argument("--coarse-batch", type=int, default=32)
    parser.add_argument("--batch", type=int, default=16)
    parser.add_argument("--coarse-lr", type=float, default=4e-4)
    parser.add_argument("--lr", type=float, default=2e-4)
    parser.add_argument("--coarse-weight", type=float, default=0.2,
                        help="weight of the 8³ prior loss during the full-resolution stage")
    parser.add_argument("--min-lr-ratio", type=float, default=0.05)
    parser.add_argument("--eval-every", type=int, default=2500)
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--val-fraction", type=float, default=0.05)
    parser.add_argument("--threads", type=int, default=max(1, (os.cpu_count() or 4) - 2))
    parser.add_argument("--coarse-scale", type=float, default=None,
                        help="prompt residual multiplier; defaults to the checkpoint's saved value, or 0.9 for older checkpoints without one")
    parser.add_argument("--init-head", default="", help="optional saved head file to start from")
    parser.add_argument("--fresh-head", action="store_true", help="ignore the checkpoint's head")
    parser.add_argument("--cache-dir", default=os.path.join(os.path.dirname(HERE), "build", "turbo-cache"))
    parser.add_argument("--keep-cache", action="store_true", help="keep the base-logit cache after training")
    parser.add_argument("--feature-epochs", type=int, default=None,
                        help="stage 0 epochs for the prompt-to-image-feature teacher; "
                             "default 60 when training, 0 for --coarse-steps 0 --steps 0")
    args = parser.parse_args()

    if args.coarse_scale is not None and not valid_coarse_scale(args.coarse_scale):
        parser.error(f"--coarse-scale must be between {COARSE_SCALE_MIN} and {COARSE_SCALE_MAX}")
    if args.coarse_steps < 0 or args.steps < 0:
        parser.error("--coarse-steps and --steps cannot be negative")
    feature_epochs = args.feature_epochs
    if feature_epochs is None:
        feature_epochs = 60 if (args.coarse_steps > 0 or args.steps > 0) else 0
    if feature_epochs < 0:
        parser.error("--feature-epochs cannot be negative")
    if args.coarse_steps > 0 and args.coarse_batch < 1:
        parser.error("--coarse-batch must be at least 1")
    if args.steps > 0 and args.batch < 1:
        parser.error("--batch must be at least 1")

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    torch.set_num_threads(max(1, args.threads))
    try:
        torch.set_num_interop_threads(1)
    except (RuntimeError, ValueError):
        pass
    try:
        torch.set_flush_denormal(True)
    except (RuntimeError, ValueError):
        pass

    base = torch.load(args.checkpoint, map_location="cpu", weights_only=False)
    if base.get("arch") != "spatial-unet":
        raise SystemExit(f"{args.checkpoint} is not a spatial U-Net checkpoint")
    try:
        if args.coarse_scale is not None:
            coarse_scale = float(args.coarse_scale)
        elif base.get("coarseScale") is not None:
            coarse_scale = saved_coarse_scale(base)
        elif args.coarse_steps > 0 or args.steps > 0 or feature_epochs > 0:
            coarse_scale = DEFAULT_COARSE_SCALE
        else:
            # Evaluation-only runs must reproduce the checkpoint's legacy score.
            coarse_scale = LEGACY_COARSE_SCALE
    except (TypeError, ValueError) as error:
        parser.error(str(error))
    if not valid_coarse_scale(coarse_scale):
        parser.error(f"--coarse-scale must be between {COARSE_SCALE_MIN} and {COARSE_SCALE_MAX}")
    frame = str(base.get("frame") or data.FRAME_LEGACY)
    import train_unet
    grid = train_unet.set_grid(int(base.get("grid", 32)))
    coarse_side = grid // 4
    occupancy, colour, texts, tokeniser = build_dataset(args.cache, 1, frame)
    summary = data.cache_summary(args.cache) or {}
    identities = data.scene_identities(summary, texts)
    val_indices, train_indices, signature = stable_validation_split(
        identities, args.val_fraction, 512, int(base.get("seed", 1234)), frame
    )
    print(f"corpus {len(texts):,} · train {len(train_indices):,} · held out {len(val_indices):,} · "
          f"split {signature} · grid {grid}³ · frame {frame}", flush=True)
    if base.get("valSignature") and base.get("valSignature") != signature:
        print(f"warning: checkpoint split {base.get('valSignature')} differs from this split {signature}",
              flush=True)

    model = SpatialModel(grid=grid)
    model.load_state_dict(base["model"])
    model.coarse_scale = coarse_scale
    model.eval()
    for parameter in model.parameters():
        parameter.requires_grad_(False)
    use_channels_last_3d(model)

    head = make_head(256, coarse_side)
    if args.fresh_head:
        print("starting a fresh prompt head", flush=True)
    elif args.init_head:
        head.load_state_dict(load_head_file(args.init_head))
        print(f"started prompt head from {args.init_head}", flush=True)
    else:
        head.load_state_dict(head_state_from_checkpoint(base))
        print("started prompt head from the checkpoint", flush=True)

    rng = np.random.default_rng(args.seed)
    started_all = time.time()
    coarse_best_step = 0
    coarse_best_metrics: dict = {}
    coarse_seconds = 0.0
    cache_seconds = 0.0
    feature_seconds = 0.0
    feature_metrics: dict = {}

    # Stage 0: tiny prompt heads regress the frozen image encoder's condition and spatial deltas.
    feature_learned = False
    if feature_epochs > 0:
        if grid == 32:
            print(f"\nstage 0 · feature teacher · {feature_epochs} epochs · 460k parameters", flush=True)
        feature_metrics, feature_seconds = learn_feature_heads(
            model, tokeniser, occupancy, texts, train_indices, val_indices, grid, feature_epochs,
        )
        feature_learned = model.text_feat is not None

    # Stage 1: massive cheap training on 8³ targets with mixed real-world wording.
    if args.coarse_steps > 0:
        print(f"\nstage 1 · coarse storm · {args.coarse_steps:,} steps · "
              f"batch {args.coarse_batch} · lr {args.coarse_lr:g}", flush=True)
        bank, starts, counts = build_variant_bank(model, tokeniser, texts, args.seed)
        print(f"prompt variants cached · {bank.shape[0]:,} variants · "
              f"mean {bank.shape[0] / len(texts):.2f} per scene", flush=True)
        coarse_all = np.zeros((len(texts), 1, coarse_side, coarse_side, coarse_side), dtype=np.float32)
        with torch.no_grad():
            for start in range(0, len(texts), 256):
                end = min(len(texts), start + 256)
                truth = torch.from_numpy(
                    occupancy[start:end].astype(np.float32)
                ).reshape(-1, 1, grid, grid, grid)
                coarse_all[start:end] = F.max_pool3d(truth, 4).numpy()
        coarse_all_t = torch.from_numpy(coarse_all)

        head.train()
        optimiser = torch.optim.AdamW(head.parameters(), lr=args.coarse_lr, weight_decay=1e-4)
        warmup = min(max(20, int(args.coarse_steps * 0.03)), args.coarse_steps)
        batches = shuffled_batches(rng, train_indices, args.coarse_batch)
        best_score = -1.0
        best_state = {key: value.detach().clone() for key, value in head.state_dict().items()}
        coarse_started = time.time()
        running = 0.0

        def run_coarse_eval(step: int) -> None:
            nonlocal best_score, best_state, coarse_best_step, coarse_best_metrics
            full = coarse_eval(head, model, tokeniser, texts, coarse_all_t, val_indices, grid, "full")
            short = coarse_eval(head, model, tokeniser, texts, coarse_all_t, val_indices, grid, "short")
            if full + short > best_score:
                best_score = full + short
                coarse_best_step = step
                coarse_best_metrics = {"step": step, "full_iou": full, "short_iou": short}
                best_state = {key: value.detach().clone() for key, value in head.state_dict().items()}
                print(f"  coarse eval {step:,}: full {full:.4f} · short {short:.4f} · best", flush=True)
            else:
                print(f"  coarse eval {step:,}: full {full:.4f} · short {short:.4f}", flush=True)

        for step in range(1, args.coarse_steps + 1):
            for group in optimiser.param_groups:
                group["lr"] = cosine_lr(args.coarse_lr, step - 1, args.coarse_steps, warmup, 0.02)
            choice = next(batches)
            offsets = (rng.random(len(choice)) * counts[choice]).astype(np.int64)
            feature_rows = starts[choice] + offsets
            features = bank[torch.from_numpy(feature_rows)]
            target = coarse_all_t[torch.from_numpy(choice)]
            logits = head(features).reshape(-1, 1, coarse_side, coarse_side, coarse_side)
            loss = coarse_occupancy_loss(logits, target)
            optimiser.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(head.parameters(), 1.0)
            optimiser.step()
            running += float(loss.detach())
            if step % 100 == 0 or step == 1:
                rate = step / max(1e-6, time.time() - coarse_started)
                print(f"  step {step:,}/{args.coarse_steps:,} loss {running / (100 if step > 1 else 1):.4f} "
                      f"lr {optimiser.param_groups[0]['lr']:.2e} {rate:.0f} it/s", flush=True)
                running = 0.0
            if args.eval_every > 0 and step % args.eval_every == 0:
                run_coarse_eval(step)
        if args.eval_every <= 0 or args.coarse_steps % args.eval_every != 0:
            run_coarse_eval(args.coarse_steps)
        head.load_state_dict(best_state)
        coarse_seconds = time.time() - coarse_started
        print(f"stage 1 done in {coarse_seconds / 60:.1f} min · best coarse full "
              f"{coarse_best_metrics['full_iou']:.4f} · short {coarse_best_metrics['short_iou']:.4f} "
              f"at step {coarse_best_step:,}", flush=True)
        del bank, starts, counts, coarse_all, coarse_all_t

    # Stage 2: full-resolution text-only objective on cached frozen decoder logits.
    best_refine_step = 0
    best_refine_metrics: dict = {}
    refine_seconds = 0.0
    cache_hit = False
    cache_built = False
    text_iou = 0.0
    image_iou = 0.0
    if args.steps > 0:
        print(f"\nstage 2 · cached full-resolution refine · {args.steps:,} steps · "
              f"batch {args.batch} · lr {args.lr:g}", flush=True)
        key = model_cache_key(model.state_dict(), grid, args.cache, frame)
        cache_started = time.time()
        feats, base_logits, cache_hit = load_or_build_cache(
            args.cache_dir, model, tokeniser, texts, grid, args.cache, key,
        )
        cache_built = not cache_hit
        cache_seconds = time.time() - cache_started
        feats_t = torch.from_numpy(feats.astype(np.float32))
        val_ids = np.asarray(val_indices, dtype=np.int64)
        val_feat = feats_t[torch.from_numpy(val_ids)]
        val_base = torch.from_numpy(
            np.asarray(base_logits[val_ids], dtype=np.float32)
        ).reshape(-1, 1, grid, grid, grid)
        val_truth = torch.from_numpy(
            occupancy[val_ids].astype(np.float32)
        ).reshape(-1, 1, grid, grid, grid)

        head.train()
        optimiser = torch.optim.AdamW(head.parameters(), lr=args.lr, weight_decay=1e-4)
        warmup = min(max(20, int(args.steps * 0.05)), args.steps)
        batches = shuffled_batches(rng, train_indices, args.batch)
        initial_text, initial_coarse = cached_eval(
            head, val_feat, val_base, val_truth, grid, coarse_side, coarse_scale
        )
        print(f"initial cached text IoU {initial_text:.4f} · coarse IoU {initial_coarse:.4f}", flush=True)
        best_text = initial_text
        best_state = {key: value.detach().clone() for key, value in head.state_dict().items()}
        best_refine_metrics = {"step": 0, "text_iou": initial_text, "coarse_iou": initial_coarse}
        refine_started = time.time()
        running = 0.0

        def run_refine_eval(step: int) -> None:
            nonlocal best_text, best_state, best_refine_step, best_refine_metrics
            current_text, current_coarse = cached_eval(
                head, val_feat, val_base, val_truth, grid, coarse_side, coarse_scale
            )
            if current_text > best_text + 1e-9:
                best_text = current_text
                best_refine_step = step
                best_refine_metrics = {"step": step, "text_iou": current_text, "coarse_iou": current_coarse}
                best_state = {key: value.detach().clone() for key, value in head.state_dict().items()}
                print(f"  cached eval {step:,}: text IoU {current_text:.4f} · coarse {current_coarse:.4f} · best",
                      flush=True)
            else:
                print(f"  cached eval {step:,}: text IoU {current_text:.4f} · coarse {current_coarse:.4f}", flush=True)

        for step in range(1, args.steps + 1):
            for group in optimiser.param_groups:
                group["lr"] = cosine_lr(args.lr, step - 1, args.steps, warmup, args.min_lr_ratio)
            choice = next(batches)
            choice_t = torch.from_numpy(choice)
            feature = feats_t[choice_t]
            base_batch = torch.from_numpy(
                np.asarray(base_logits[choice], dtype=np.float32)
            ).reshape(-1, 1, grid, grid, grid)
            truth = torch.from_numpy(
                occupancy[choice].astype(np.float32)
            ).reshape(-1, 1, grid, grid, grid)
            coarse_truth = F.max_pool3d(truth, 4)
            coarse_logits = head(feature).reshape(-1, 1, coarse_side, coarse_side, coarse_side)
            final = base_batch + coarse_scale * F.interpolate(coarse_logits, size=grid, mode="nearest")
            loss = occupancy_loss(final, truth)
            if args.coarse_weight > 0:
                loss = loss + args.coarse_weight * coarse_occupancy_loss(coarse_logits, coarse_truth)
            optimiser.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(head.parameters(), 1.0)
            optimiser.step()
            running += float(loss.detach())
            if step % 100 == 0 or step == 1:
                rate = step / max(1e-6, time.time() - refine_started)
                print(f"  step {step:,}/{args.steps:,} loss {running / (100 if step > 1 else 1):.4f} "
                      f"lr {optimiser.param_groups[0]['lr']:.2e} {rate:.1f} it/s", flush=True)
                running = 0.0
            if args.eval_every > 0 and step % args.eval_every == 0:
                run_refine_eval(step)
        if args.eval_every <= 0 or args.steps % args.eval_every != 0:
            run_refine_eval(args.steps)
        head.load_state_dict(best_state)
        refine_seconds = time.time() - refine_started
        print(f"stage 2 done in {refine_seconds / 60:.1f} min · best cached text IoU {best_text:.4f} "
              f"at refine step {best_refine_step:,}", flush=True)
        del feats, base_logits, feats_t, val_feat, val_base, val_truth

    # Merge the trained head into the frozen U-Net and measure the exact app path.
    trained_state = {key: value.detach().cpu().clone() for key, value in base["model"].items()}
    head_final = {key: value.detach().cpu().clone() for key, value in head.state_dict().items()}
    set_head_state(trained_state, head_final)
    if model.text_feat is not None:
        for key, value in model.text_feat.state_dict().items():
            trained_state[f"text_feat.{key}"] = value.detach().cpu().clone()
    model.load_state_dict(trained_state)
    model.eval()
    print("\nmeasuring the merged checkpoint on the held-out split", flush=True)
    text_iou, image_iou = full_model_eval(model, tokeniser, occupancy, texts, val_indices, grid)
    base_text = float(base.get("textIou", 0) or 0)
    base_image = float(base.get("imageIou", 0) or 0)
    print(f"merged held-out · text IoU {text_iou:.4f} (base {base_text:.4f}) · "
          f"image+text IoU {image_iou:.4f} (base {base_image:.4f})", flush=True)

    base_step = int(base.get("step", 0))
    selected_coarse = int(coarse_best_step if args.coarse_steps > 0 else 0)
    selected_refine = int(best_refine_step if args.steps > 0 else 0)
    selected_head_steps = selected_coarse + selected_refine
    head_steps_run = int(args.coarse_steps) + int(args.steps)
    total_step = base_step + selected_head_steps
    steps_run = base_step + head_steps_run
    checkpoint_revision = max(MODEL_REVISION if model.text_feat is not None else 5,
                              int(base.get("modelRevision", 3) or 3))
    checkpoint = dict(base)
    checkpoint.update({
        "step": total_step,
        "bestStep": total_step,
        "baseStep": base_step,
        "headSteps": selected_head_steps,
        "headStepsRun": head_steps_run,
        "stepsRun": steps_run,
        "coarseStepsRun": int(args.coarse_steps),
        "refineStepsRun": int(args.steps),
        "selectedCoarseStep": selected_coarse,
        "selectedRefineStep": selected_refine,
        "coarseBestStep": selected_coarse,
        "refineBestStep": selected_refine,
        "coarseScale": float(coarse_scale),
        "textIou": float(text_iou),
        "imageIou": float(image_iou),
        "valLoss": round(1.0 - float(image_iou), 4),
        "valSignature": signature,
        "modelRevision": checkpoint_revision,
        "featureEpochs": int(feature_epochs if feature_learned else (int(base.get("featureEpochs", 0) or 0) if model.text_feat is not None else 0)),
        "featureTrainedThisRun": bool(feature_learned),
        "featureSeconds": round(float(feature_seconds if feature_learned else base.get("featureSeconds", feature_seconds)), 1),
        "featureMetrics": feature_metrics or (base.get("featureMetrics", {}) if model.text_feat is not None else {}),
        "model": trained_state,
        "headTrain": {
            "method": "feature-teacher+cached-backbone-replay",
            "tokeniserVersion": TOKENISER_VERSION,
            "coarseScale": float(coarse_scale),
            "modelRevision": checkpoint_revision,
            "featureEpochs": int(feature_epochs if feature_learned else (int(base.get("featureEpochs", 0) or 0) if model.text_feat is not None else 0)),
            "featureTrainedThisRun": bool(feature_learned),
            "featureSeconds": round(float(feature_seconds if feature_learned else base.get("featureSeconds", feature_seconds)), 1),
            "featureMetrics": feature_metrics or (base.get("featureMetrics", {}) if model.text_feat is not None else {}),
            "coarseStepsRun": int(args.coarse_steps),
            "refineStepsRun": int(args.steps),
            "selectedCoarseStep": selected_coarse,
            "selectedRefineStep": selected_refine,
            "selectedHeadSteps": selected_head_steps,
            "headStepsRun": head_steps_run,
            "coarseLr": float(args.coarse_lr),
            "refineLr": float(args.lr),
            "coarseBatch": int(args.coarse_batch),
            "refineBatch": int(args.batch),
            "coarseWeight": float(args.coarse_weight),
            "seed": int(args.seed),
            "cacheHit": bool(cache_hit),
            "cacheBuilt": bool(cache_built),
            "cacheSeconds": round(float(cache_seconds), 1),
            "coarseSeconds": round(float(coarse_seconds), 1),
            "refineSeconds": round(float(refine_seconds), 1),
            "coarseMetrics": coarse_best_metrics,
            "refineMetrics": best_refine_metrics,
        },
    })
    # Legacy notes from folded pre-field checkpoints do not describe newly trained weights.
    for legacy_field in ("effectiveCoarseScale", "coarseWeightFold", "postFoldEval"):
        checkpoint.pop(legacy_field, None)
    if isinstance(checkpoint.get("ema"), dict):
        ema = dict(checkpoint["ema"])
        for key, value in head_final.items():
            full_name = f"text_coarse.{key}"
            if full_name in ema:
                ema[full_name] = value.clone()
        if model.text_feat is not None:
            for key, value in model.text_feat.state_dict().items():
                ema[f"text_feat.{key}"] = value.detach().clone()
        checkpoint["ema"] = ema
    zero_head_optimiser_state(checkpoint, model)

    os.makedirs(os.path.dirname(os.path.abspath(args.out)) or ".", exist_ok=True)
    temporary = args.out + ".tmp"
    torch.save(checkpoint, temporary)
    os.replace(temporary, args.out)
    print(f"wrote {args.out} · selected step {total_step:,} "
          f"(base {base_step:,} + selected head {selected_head_steps:,}; ran {head_steps_run:,} head steps)",
          flush=True)

    if args.export_json:
        from export_unet import export_checkpoint_json
        export_checkpoint_json(args.out, args.export_json, image_iou, text_iou, args.vocab)
        print(f"wrote {args.export_json}", flush=True)

    if args.steps > 0:
        if args.keep_cache:
            print(f"kept cached backbone logits in {args.cache_dir}", flush=True)
        elif args.cache_dir.strip() and os.path.isdir(args.cache_dir):
            shutil.rmtree(args.cache_dir, ignore_errors=True)
            print(f"removed temporary cache {args.cache_dir}", flush=True)

    print(f"total time {(time.time() - started_all) / 60:.1f} min", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
