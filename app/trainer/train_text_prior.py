"""Train the prompt-only 8³ shape prior used by the v7 spatial model.

The shipped 14,961-step U-Net is strong with a reference silhouette (IoU ~0.740) but its
text-only path collapses toward an average blob (0.2457632 on the fixed held-out split).
This script freezes that checkpoint, trains only the prompt-to-8³ occupancy head on the
training identities, and writes a new checkpoint whose prompt-only path is the frozen
U-Net logits plus the head's residual at the measured 0.5 scale. The reference path is
unchanged by construction.

The held-out split is the same identity-based split used by eval_text_iou.py and
train_unet.py: seed 1234, 5%, cap 512. Never tune on the held-out indices.

    python trainer/train_text_prior.py \
        --checkpoint "%LOCALAPPDATA%/StudioForge/trainer/own-unet.pt" \
        --cache build/bundle/trainer/scenes_cache.npz \
        --out build/candidate-head.pt \
        --steps 1200 --seed 7

Then measure with:

    python trainer/eval_text_iou.py --checkpoint build/candidate-head.pt \
        --cache build/bundle/trainer/scenes_cache.npz --out build/eval-candidate.json
"""

from __future__ import annotations

import argparse
import os
import sys

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import train_anywhere as data  # noqa: E402
from train_unet import (  # noqa: E402
    GRID,
    SpatialModel,
    build_dataset,
    coarse_occupancy_loss,
    stable_validation_split,
)


def batch_tokens(tokeniser, texts, indices) -> torch.Tensor:
    rows = []
    for index in indices:
        tokens = tokeniser.encode(texts[int(index)])[:16]
        rows.append(tokens + [0] * (16 - len(tokens)))
    return torch.tensor(rows, dtype=torch.long)


def text_features(model: SpatialModel, tokens: torch.Tensor) -> torch.Tensor:
    mask = tokens.ne(0)
    embedded = model.embedding(tokens)
    scores = model.attention(embedded).squeeze(-1).masked_fill(~mask, -1e4)
    weights = torch.softmax(scores, dim=1) * mask.float()
    weights = weights / weights.sum(1, keepdim=True).clamp(min=1)
    pooled = (embedded * weights.unsqueeze(-1)).sum(1)
    return model.text(pooled)


def iou_at_half(logits: torch.Tensor, truth: torch.Tensor) -> float:
    predicted = torch.sigmoid(logits) > 0.5
    target = truth > 0.5
    intersection = (predicted & target).sum((1, 2, 3, 4)).float()
    union = (predicted | target).sum((1, 2, 3, 4)).float()
    return float((intersection / union.clamp(min=1)).mean())


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--checkpoint", default=os.path.join(
        os.environ.get("LOCALAPPDATA", "."), "StudioForge", "trainer", "own-unet.pt"))
    parser.add_argument("--cache", default=os.path.join(
        os.path.dirname(HERE), "build", "bundle", "trainer", "scenes_cache.npz"))
    parser.add_argument("--out", default="build/candidate-head.pt")
    parser.add_argument("--steps", type=int, default=1200)
    parser.add_argument("--batch", type=int, default=64)
    parser.add_argument("--lr", type=float, default=5e-4)
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--val-fraction", type=float, default=0.05)
    parser.add_argument("--threads", type=int, default=max(1, (os.cpu_count() or 4) - 2))
    parser.add_argument("--scale", type=float, default=0.5, help="residual scale measured on validation")
    args = parser.parse_args()

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    torch.set_num_threads(max(1, args.threads))
    try:
        torch.set_num_interop_threads(1)
    except (RuntimeError, ValueError):
        pass

    base = torch.load(args.checkpoint, map_location="cpu", weights_only=False)
    frame = str(base.get("frame") or data.FRAME_LEGACY)
    import train_unet
    grid = train_unet.set_grid(int(base.get("grid", 32)))
    coarse_side = grid // 4
    occupancy, colour, texts, tokeniser = build_dataset(args.cache, 1, frame)
    val_indices, train_indices, signature = stable_validation_split(
        [str(text) for text in texts], args.val_fraction, 512, base.get("seed", 1234), frame
    )
    print(f"training {len(train_indices):,} · held out {len(val_indices):,} · split {signature}", flush=True)

    model = SpatialModel(grid=grid)
    # Older app checkpoints omit optional heads; strict loading would reject them even though
    # the prompt path this script trains does not use those heads.
    model.load_state_dict(base["model"], strict=False)
    model.eval()
    for parameter in model.parameters():
        parameter.requires_grad_(False)

    # Precompute the frozen text representation and the 8³ target once. This is the whole
    # reason the head can be trained in minutes rather than another full U-Net pass.
    features, targets = [], []
    with torch.no_grad():
        for start in range(0, len(occupancy), 128):
            indices = np.arange(start, min(len(occupancy), start + 128))
            tokens = batch_tokens(tokeniser, texts, indices)
            features.append(text_features(model, tokens))
            truth = torch.from_numpy(occupancy[indices].astype(np.float32)).reshape(-1, 1, grid, grid, grid)
            targets.append(F.max_pool3d(truth, 4))
    features = torch.cat(features)
    targets = torch.cat(targets)
    train_ids = torch.tensor(train_indices, dtype=torch.long)
    val_ids = torch.tensor(val_indices, dtype=torch.long)

    head = nn.Sequential(nn.Linear(256, 256), nn.SiLU(), nn.Linear(256, coarse_side ** 3))
    optimiser = torch.optim.AdamW(head.parameters(), lr=args.lr, weight_decay=1e-4)
    rng = np.random.default_rng(args.seed)
    for step in range(1, args.steps + 1):
        ids = torch.tensor(rng.choice(train_indices, size=min(args.batch, len(train_indices)), replace=False), dtype=torch.long)
        logits = head(features[ids]).reshape(-1, 1, coarse_side, coarse_side, coarse_side)
        loss = coarse_occupancy_loss(logits, targets[ids])
        optimiser.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(head.parameters(), 1.0)
        optimiser.step()
        if step % 200 == 0:
            with torch.no_grad():
                coarse = head(features[val_ids]).reshape(-1, 1, coarse_side, coarse_side, coarse_side)
                print(f"step {step} loss {float(loss):.4f} coarse IoU {iou_at_half(coarse, targets[val_ids]):.4f}", flush=True)

    state = model.state_dict()
    for name, value in head.state_dict().items():
        state[f"text_coarse.{name}"] = value.detach().clone()
    model.load_state_dict(state)
    model.coarse_scale = float(args.scale)

    # Measure the actual 32³ prompt-only result before writing the checkpoint.
    text_scores, image_scores = [], []
    with torch.no_grad():
        for start in range(0, len(val_indices), 16):
            ids = val_indices[start:start + 16]
            tokens = batch_tokens(tokeniser, texts, ids)
            truth = torch.from_numpy(occupancy[ids].astype(np.float32)).reshape(-1, 1, grid, grid, grid)
            image = torch.zeros(len(ids), 3, grid, grid)
            text_logits, _ = model(tokens, image, apply_coarse=True)
            image = torch.from_numpy(
                np.stack([data.image_input(occupancy[int(i)], grid, 3) for i in ids]).astype(np.float32)
            ).reshape(-1, 3, grid, grid)
            image_logits, _ = model(tokens, image, apply_coarse=False)
            text_scores.append(iou_at_half(text_logits, truth))
            image_scores.append(iou_at_half(image_logits, truth))
    text_iou = float(np.mean(text_scores))
    image_iou = float(np.mean(image_scores))

    trained = {name: tensor.detach().cpu().clone() for name, tensor in model.state_dict().items()}
    # A base checkpoint without the optional 4³ prompt head must not gain an untrained one on
    # export: the export decides the head list from the keys present here.
    if not any(name.startswith("text_volume.") for name in base["model"]):
        trained = {name: tensor for name, tensor in trained.items() if not name.startswith("text_volume.")}
    checkpoint = dict(base)
    checkpoint.update({
        "step": int(base.get("step", 0)) + args.steps,
        "baseStep": int(base.get("step", 0)),
        "coarseSteps": int(args.steps),
        "coarseScale": float(args.scale),
        "textIou": text_iou,
        "imageIou": image_iou,
        "valSignature": signature,
        "modelRevision": 3,
        "model": trained,
    })
    os.makedirs(os.path.dirname(os.path.abspath(args.out)) or ".", exist_ok=True)
    temporary = args.out + ".tmp"
    torch.save(checkpoint, temporary)
    os.replace(temporary, args.out)
    print(f"wrote {args.out} · step {checkpoint['step']:,} · text IoU {text_iou:.6f} · image IoU {image_iou:.6f}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
