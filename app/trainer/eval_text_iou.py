"""Reproducible held-out text-only evaluation for StudioForge geometry checkpoints.

This is the protocol used to compare the shipped 14,961-step checkpoint with candidates:

  * the cached public Cap3D/ABO corpus (default: build/bundle/trainer/scenes_cache.npz,
    10,867 scenes);
  * seed 1234, a 5% identity-based holdout (max 512 scenes), split by source id exactly
    like train_unet.py, so appended corpus rows do not move existing scenes between
    train and validation and repeated captions cannot leak across the split;
  * prompt tokens from train_anywhere.Tokeniser, which mirrors the app's TypeScript
    tokenise() (same trigram order, subword fill and 16-token cap);
  * the checkpoint's own voxel frame (the quick-trained baseline used `legacy`);
  * batch 16, exactly the validation batching in train_unet.py;
  * image input replaced by zeros (the app's "no reference image" path);
  * occupancy IoU at threshold 0.5, per-batch mean then mean across batches;
  * no colour or texture input.

The output is JSON so baseline and candidate numbers can be compared directly. Run it with
the same cache for both checkpoints; never compare scores measured on different caches or
frames.

    trainer/runtime/python.exe trainer/eval_text_iou.py \
        --checkpoint "%LOCALAPPDATA%/StudioForge/trainer/own-unet.pt" \
        --cache build/bundle/trainer/scenes_cache.npz \
        --out eval-baseline.json
"""

from __future__ import annotations

import argparse
import json
import os
import sys

import numpy as np
import torch
from torch.utils.data import DataLoader

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import train_anywhere as data  # noqa: E402
from train_unet import GRID, SpatialModel, build_dataset, saved_coarse_scale, stable_validation_split  # noqa: E402


def evaluate(checkpoint: str, cache: str, seed: int, val_fraction: float, limit: int,
             threads: int) -> dict:
    torch.set_num_threads(max(1, threads))
    try:
        torch.set_num_interop_threads(1)
    except (RuntimeError, ValueError):
        pass

    saved = torch.load(checkpoint, map_location="cpu", weights_only=False)
    if saved.get("arch") != "spatial-unet":
        raise SystemExit(f"{checkpoint} is not a spatial U-Net checkpoint")
    frame = str(saved.get("frame") or data.FRAME_LEGACY)
    import train_unet
    grid = train_unet.set_grid(int(saved.get("grid", 32)))
    occupancy, colour, texts, tokeniser = build_dataset(cache, 1, frame)
    # Match train_unet.py: split by source identity, not by caption. Repeated captions such
    # as "a green bush" would otherwise fold many different scenes into one identity and
    # let scenes with the same wording leak across the split.
    identities = data.scene_identities(data.cache_summary(cache), texts)
    val_indices, train_indices, signature = stable_validation_split(
        identities, val_fraction, 512, seed, frame
    )
    if limit:
        val_indices = val_indices[:limit]

    model = SpatialModel(grid=grid)
    model.load_state_dict(saved["model"])
    try:
        model.coarse_scale = saved_coarse_scale(saved)
    except ValueError as error:
        raise SystemExit(str(error))
    model.eval()
    batch = max(1, min(16, len(val_indices)))
    loader = DataLoader(
        data.Scenes(occupancy, colour, tokeniser, 1, val_indices, None, blocks=False),
        batch_size=batch,
        shuffle=False,
        num_workers=0,
    )

    text_scores: list[float] = []
    image_scores: list[float] = []
    text_hits = text_union = 0
    with torch.no_grad():
        for tokens, truth, _colour_truth, _block, _block_colour, image, _texture in loader:
            tokens = tokens.long()
            truth = truth.reshape(-1, 1, grid, grid, grid)
            image = image.reshape(-1, 3, grid, grid)
            for use_image, scores in ((False, text_scores), (True, image_scores)):
                logits, _ = model(
                    tokens, image if use_image else torch.zeros_like(image),
                    apply_coarse=not use_image,
                )
                predicted = torch.sigmoid(logits) > 0.5
                target = truth > 0.5
                inter = (predicted & target).sum((1, 2, 3, 4)).float()
                union = (predicted | target).sum((1, 2, 3, 4)).float()
                scores.append(float((inter / union.clamp(min=1)).mean().item()))
                if not use_image:
                    text_hits += int(inter.sum().item())
                    text_union += int(union.sum().item())

    return {
        "checkpoint": os.path.abspath(checkpoint),
        "cache": os.path.abspath(cache),
        "checkpointStep": int(saved.get("step", 0)),
        "checkpointRecordedTextIou": float(saved.get("textIou", 0) or 0),
        "checkpointRecordedImageIou": float(saved.get("imageIou", 0) or 0),
        "frame": frame,
        "scenes": len(texts),
        "trainScenes": len(train_indices),
        "heldOutScenes": len(val_indices),
        "evalLimit": int(limit),
        "seed": int(seed),
        "valFraction": float(val_fraction),
        "batch": int(batch),
        "splitSignature": signature,
        "metric": "text-only occupancy IoU at 0.5; per-batch mean, then mean across batches",
        "textIou": float(np.mean(text_scores)) if text_scores else 0.0,
        "imageTextIou": float(np.mean(image_scores)) if image_scores else 0.0,
        "textMicroIou": float(text_hits / text_union) if text_union else 0.0,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--checkpoint", default=os.path.join(
        os.environ.get("LOCALAPPDATA", "."), "StudioForge", "trainer", "own-unet.pt"))
    parser.add_argument("--cache", default=os.path.join(
        os.path.dirname(HERE), "build", "bundle", "trainer", "scenes_cache.npz"))
    parser.add_argument("--seed", type=int, default=1234)
    parser.add_argument("--val-fraction", type=float, default=0.05)
    parser.add_argument("--limit", type=int, default=0, help="evaluate only the first N held-out scenes")
    parser.add_argument("--threads", type=int, default=max(1, (os.cpu_count() or 4) - 2))
    parser.add_argument("--out", default="", help="optional JSON output path")
    args = parser.parse_args()

    result = evaluate(args.checkpoint, args.cache, args.seed, args.val_fraction, args.limit, args.threads)
    print(json.dumps(result, indent=2), flush=True)
    if args.out:
        with open(args.out, "w", encoding="utf8") as handle:
            json.dump(result, handle, indent=2)
        print(f"wrote {args.out}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
