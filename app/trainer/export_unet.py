"""Export own-unet.pt to electron/ownUnetWeights.ts and, optionally, own-model.json.

The app runs this model in TypeScript (no Python at build time), so tensors are flattened
in one fixed order. Keep this list in sync with electron/ownUnetInference.ts.

The JSON form is the one the app's contribution loop can write into its imports folder:
the same metadata, but as pure JSON instead of a TypeScript module.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys

import torch
import train_unet

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from train_unet import BLOCK_COLOUR, BLOCK_GRID, COLOUR_GRID, GRID, SpatialModel, set_grid  # noqa: E402


ORDER = [
    "embedding.weight",
    "attention.weight", "attention.bias",
    "text.0.weight", "text.0.bias", "text.2.weight", "text.2.bias",
    "text_volume.0.weight", "text_volume.0.bias",
    "text_volume.2.weight", "text_volume.2.bias",
    "text_coarse.0.weight", "text_coarse.0.bias",
    "text_coarse.2.weight", "text_coarse.2.bias",
    "image.0.weight", "image.0.bias",
    "image.1.weight", "image.1.bias",
    "image.3.weight", "image.3.bias",
    "image.4.weight", "image.4.bias",
    "image.6.weight", "image.6.bias",
    "image.7.weight", "image.7.bias",
    "image_projection.weight", "image_projection.bias",
    "image_spatial.weight", "image_spatial.bias",
    "image_skip8.weight", "image_skip8.bias",
    "image_skip16.weight", "image_skip16.bias",
    "image_skip32.weight", "image_skip32.bias",
    "condition.0.weight", "condition.0.bias",
    "constant",
    "block1.norm1.weight", "block1.norm1.bias",
    "block1.conv1.weight", "block1.conv1.bias",
    "block1.norm2.weight", "block1.norm2.bias",
    "block1.conv2.weight", "block1.conv2.bias",
    "block1.film.weight", "block1.film.bias",
    "up1.weight", "up1.bias",
    "block2.norm1.weight", "block2.norm1.bias",
    "block2.conv1.weight", "block2.conv1.bias",
    "block2.norm2.weight", "block2.norm2.bias",
    "block2.conv2.weight", "block2.conv2.bias",
    "block2.film.weight", "block2.film.bias",
    "up2.weight", "up2.bias",
    "block3.norm1.weight", "block3.norm1.bias",
    "block3.conv1.weight", "block3.conv1.bias",
    "block3.norm2.weight", "block3.norm2.bias",
    "block3.conv2.weight", "block3.conv2.bias",
    "block3.film.weight", "block3.film.bias",
    "up3.weight", "up3.bias",
    "block4.norm1.weight", "block4.norm1.bias",
    "block4.conv1.weight", "block4.conv1.bias",
    "block4.norm2.weight", "block4.norm2.bias",
    "block4.conv2.weight", "block4.conv2.bias",
    "block4.film.weight", "block4.film.bias",
    "occupancy.weight", "occupancy.bias",
    "colour.weight", "colour.bias",
    "text_feat.cond.0.weight", "text_feat.cond.0.bias",
    "text_feat.cond.2.weight", "text_feat.cond.2.bias",
    "text_feat.spatial.0.weight", "text_feat.spatial.0.bias",
    "text_feat.spatial.2.weight", "text_feat.spatial.2.bias",
]


def load_vocab(path: str = "") -> list[str]:
    """Read the 606-token vocabulary the app's tokeniser uses.

    A packaged contribution pass cannot see the TypeScript source inside app.asar, so the
    trainer ships trainer/vocab.json. A development run can still parse ownVoxelWeights.ts.
    """
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    candidates = [path] if path else [
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "vocab.json"),
        os.path.join(root, "electron", "ownVoxelWeights.ts"),
    ]
    for candidate in candidates:
        if not candidate or not os.path.exists(candidate):
            continue
        if candidate.endswith(".json"):
            with open(candidate, encoding="utf8") as handle:
                vocab = json.load(handle)
        else:
            source = open(candidate, encoding="utf8").read()
            marker = "const META = "
            if marker not in source:
                continue
            start = source.index(marker) + len(marker)
            end = source.index("\n", start)
            meta = json.loads(start and source[start:end].rstrip().rstrip(";"))
            vocab = meta.get("vocab")
        if isinstance(vocab, list) and len(vocab) == 606:
            return vocab
    raise SystemExit("could not find the 606-word vocabulary (looked for trainer/vocab.json)")


def metadata_from_saved(saved: dict, image_iou: float | None = None,
                        text_iou: float | None = None, vocab_path: str = "") -> dict:
    grid = int(saved.get("grid", GRID))
    set_grid(grid)
    colour_grid = train_unet.COLOUR_GRID
    model = SpatialModel(grid=grid)
    model.load_state_dict(saved["model"])
    state = model.state_dict()
    has_text_volume = "text_volume.2.weight" in state and "text_volume.2.weight" in saved["model"]
    has_text_coarse = "text_coarse.2.weight" in state and "text_coarse.2.weight" in saved["model"]
    has_text_feat = "text_feat.cond.0.weight" in state and "text_feat.cond.0.weight" in saved["model"]
    try:
        coarse_scale = train_unet.saved_coarse_scale(saved)
    except ValueError as error:
        raise SystemExit(str(error))
    order = ORDER if has_text_volume else [name for name in ORDER if not name.startswith("text_volume.")]
    if not has_text_coarse:
        order = [name for name in order if not name.startswith("text_coarse.")]
    if not has_text_feat:
        order = [name for name in order if not name.startswith("text_feat.")]
    missing = [name for name in order if name not in state]
    if missing:
        raise SystemExit(f"checkpoint is missing {missing}")
    chunks = [state[name].detach().cpu().float().contiguous().numpy().tobytes() for name in order]
    payload = b"".join(chunks)
    count = len(payload) // 4
    vocab = load_vocab(vocab_path)
    metadata = {
        "trained": True,
        "version": 8 if (grid != 32 or has_text_feat) else (7 if (has_text_volume or has_text_coarse) else 6),
        "arch": "spatial-unet",
        "grid": grid,
        "colourGrid": colour_grid,
        "hidden": saved.get("condition", 256),
        "embed": 64,
        "weightCount": count,
        "subwords": 512,
        "image": {"size": grid, "channels": 3},
        "heads": [
            {"style": "smooth", "grid": grid, "colourGrid": colour_grid},
        ],
        "vocab": vocab,
        # New exports opt into the public-corpus colour prior and the stronger trained-colour
        # blend. Older checkpoints without this flag keep their exact previous texture path.
        "texturePrior": True,
        "textVolume": bool(has_text_volume),
        "textCoarse": bool(has_text_coarse),
        "textFeat": bool(has_text_feat),
        "coarseScale": coarse_scale,
        "weights": base64.b64encode(payload).decode("ascii"),
        "meta": {
            "steps": int(saved.get("step", 0)),
            "scenes": int(saved.get("scenes", 7867)),
            "styles": "smooth",
            "image": f"front/right/rear silhouettes {grid}x{grid}",
            "valLoss": saved.get("valLoss"),
            "imageIou": float(image_iou if image_iou is not None else saved.get("imageIou", 0)),
            "textIou": float(text_iou if text_iou is not None else saved.get("textIou", 0)),
            "unetImageIou": float(saved.get("imageIou", 0)),
            "ensemble": "text model 10% + spatial U-Net 90% probabilities",
            "bestStep": int(saved.get("step", 0)),
            # Voxel frame the checkpoint learned. "legacy" is the library's own corner-anchored
            # frame; "centred" means the model predicts centred/scaled volumes.
            "frame": str(saved.get("frame", "legacy")),
            "ema": bool(saved.get("ema", False)),
            "focusPrompt": str(saved.get("focusPrompt", "") or ""),
            "focusIou": saved.get("focusIou"),
            # Bump when the held-out split or metric changes. Loaders may compare absolute
            # validation losses only within one model revision.
            "modelRevision": 4 if grid != 32 else int(saved.get("modelRevision", 3 if has_text_volume else 2)),
            "source": "local-spatial-unet",
        },
    }
    return metadata


def write_ts(path: str, metadata: dict) -> None:
    body = json.dumps(metadata, separators=(",", ":"))
    text = (
        "/** Generated by trainer/export_unet.py. Do not edit by hand. */\n"
        'import type { OwnModel } from "./ownVoxelModel";\n\n'
        f"export const SPATIAL_UNET = {body} as unknown as OwnModel;\n"
    )
    open(path, "w", encoding="utf8").write(text)


def write_json(path: str, metadata: dict) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    temporary = path + ".tmp"
    with open(temporary, "w", encoding="utf8") as handle:
        json.dump(metadata, handle, separators=(",", ":"))
    os.replace(temporary, path)


def export_checkpoint_json(checkpoint: str, out_json: str, image_iou: float | None = None,
                           text_iou: float | None = None, vocab_path: str = "") -> None:
    saved = torch.load(checkpoint, map_location="cpu", weights_only=False)
    metadata = metadata_from_saved(saved, image_iou, text_iou, vocab_path)
    write_json(out_json, metadata)
    print(f"wrote {out_json} · {metadata['weightCount']:,} floats · "
          f"{len(metadata['weights']) / 1.4e6:.1f} MB", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--checkpoint", default=os.path.join(os.environ.get("LOCALAPPDATA", "."), "StudioForge", "trainer", "own-unet.pt"))
    # The app runs this model as an ensemble with the installed text model, so the score that
    # decides whether it is adopted has to be the ensemble's, measured by trainer/eval_models.py.
    parser.add_argument("--image-iou", type=float, default=None, help="measured ensemble image+text IoU")
    parser.add_argument("--text-iou", type=float, default=None, help="measured ensemble text-only IoU")
    parser.add_argument("--vocab", default="", help="606-word vocabulary JSON (defaults to trainer/vocab.json)")
    default_ts = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "electron", "ownUnetWeights.ts")
    parser.add_argument("--out", default="", help="TypeScript model output; defaults to electron/ownUnetWeights.ts unless --out-json is used alone")
    parser.add_argument("--out-json", default="", help="write a pure JSON model the app can import")
    args = parser.parse_args()
    if not args.out and not args.out_json:
        args.out = default_ts
    elif not args.out:
        # Exporting an importable JSON candidate must not overwrite the bundled app model.
        args.out = ""

    saved = torch.load(args.checkpoint, map_location="cpu", weights_only=False)
    metadata = metadata_from_saved(saved, args.image_iou, args.text_iou, args.vocab)
    if args.out:
        write_ts(args.out, metadata)
        print(f"wrote {args.out} · {metadata['weightCount']:,} floats · {os.path.getsize(args.out) / 1e6:.1f} MB")
    if args.out_json:
        write_json(args.out_json, metadata)
        print(f"wrote {args.out_json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
