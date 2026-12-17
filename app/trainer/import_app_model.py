"""Convert an app-format model.json back into a trainable own-unet.pt checkpoint.

The app ships a flat float32 weight blob in the same fixed ORDER that export_unet.py writes.
Reversing that order lets the trainer fine-tune the model a user actually has installed instead
of starting from an older checkpoint whose image branch may be weaker.

    python trainer/import_app_model.py \
        --model "%APPDATA%/StudioForge AI/own-model/model.json" \
        --out trainer/active-unet.pt
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys

import numpy as np
import torch

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from export_unet import ORDER  # noqa: E402
from train_unet import SpatialModel, saved_coarse_scale, set_grid  # noqa: E402


def convert(model_path: str, out_path: str) -> dict:
    with open(model_path, encoding="utf8") as handle:
        metadata = json.load(handle)
    if metadata.get("arch") != "spatial-unet":
        raise SystemExit(f"{model_path} is not a spatial-unet model")

    grid = int(metadata.get("grid", 32))
    set_grid(grid)
    try:
        coarse_scale = saved_coarse_scale(metadata)
    except ValueError as error:
        raise SystemExit(str(error))
    model = SpatialModel(grid=grid)
    model.coarse_scale = coarse_scale
    if metadata.get("textFeat") is True and grid == 32:
        model.enable_text_feat()
    template = model.state_dict()

    order = list(ORDER)
    if not metadata.get("textVolume"):
        order = [name for name in order if not name.startswith("text_volume.")]
    if not metadata.get("textCoarse"):
        order = [name for name in order if not name.startswith("text_coarse.")]
    if not metadata.get("textFeat") or grid != 32:
        order = [name for name in order if not name.startswith("text_feat.")]

    payload = np.frombuffer(base64.b64decode(metadata["weights"]), dtype=np.float32)
    state: dict[str, torch.Tensor] = {}
    offset = 0
    for name in order:
        shape = tuple(int(value) for value in template[name].shape)
        count = int(np.prod(shape))
        if offset + count > payload.size:
            raise SystemExit(f"{model_path} ended early while reading {name}")
        state[name] = torch.from_numpy(payload[offset:offset + count].copy()).view(shape)
        offset += count
    if offset != payload.size:
        raise SystemExit(f"{model_path} has {payload.size - offset} unused floats")
    if metadata.get("weightCount") and int(metadata["weightCount"]) != payload.size:
        raise SystemExit("weightCount does not match the payload")
    model.load_state_dict(state, strict=False)

    meta = metadata.get("meta") or {}
    checkpoint = {
        "format": 2,
        "arch": "spatial-unet",
        "grid": grid,
        "colourGrid": int(metadata.get("colourGrid", 16)),
        "condition": int(metadata.get("hidden", 256)),
        "vocab": metadata.get("vocab"),
        "step": int(meta.get("steps", 0)),
        "scenes": int(meta.get("scenes", 0)),
        "valLoss": meta.get("valLoss"),
        "imageIou": float(meta.get("imageIou", 0)),
        "textIou": float(meta.get("textIou", 0)),
        "frame": str(meta.get("frame", "legacy")),
        "ema": bool(meta.get("ema", False)),
        "modelRevision": int(meta.get("modelRevision", 3)),
        "coarseScale": coarse_scale,
        "seed": 1234,
        # Only the heads present in the installed model: an untrained optional head must not
        # come back to life with random weights when this checkpoint is exported again.
        "model": {name: tensor.detach().cpu().clone() for name, tensor in state.items()},
    }
    os.makedirs(os.path.dirname(os.path.abspath(out_path)) or ".", exist_ok=True)
    temporary = out_path + ".tmp"
    torch.save(checkpoint, temporary)
    os.replace(temporary, out_path)
    return checkpoint


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True, help="app-format model.json")
    parser.add_argument("--out", required=True, help="checkpoint .pt to write")
    args = parser.parse_args()
    checkpoint = convert(args.model, args.out)
    print(
        f"wrote {args.out} · step {checkpoint['step']:,} · grid {checkpoint['grid']} · "
        f"image IoU {checkpoint['imageIou']:.3f} · text IoU {checkpoint['textIou']:.3f}",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
