"""Held-out comparison of StudioForge's two trained models and their ensemble.

The app ships a 5-layer MLP (attn-residual, 74k steps) and a conditional 3D U-Net. This script
runs both on the same val split of the cached corpus, with the same tokeniser and the same
front/right/rear silhouette input the app feeds them, so "which model is better" is measured
rather than assumed. It also scores several blends of the two, because two independently
trained models often beat either one alone.

    trainer/runtime/python.exe trainer/eval_models.py
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import train_anywhere as data  # noqa: E402
from train_unet import GRID, SpatialModel, build_dataset  # noqa: E402

DEFAULT_MLP = os.path.join(os.environ.get("LOCALAPPDATA", "."), "StudioForge", "contribute", "own-model.json")
DEFAULT_UNET = os.path.join(os.environ.get("LOCALAPPDATA", "."), "StudioForge", "trainer", "own-unet.pt")


# ---------------------------------------------------------------- app tokeniser (TS port)

def fnv1a(text: str) -> int:
    value = 0x811C9DC5
    for byte in text.encode("utf8"):
        value ^= byte
        value = (value * 0x01000193) & 0xFFFFFFFF
    return value


def subword_ids(word: str, buckets: int) -> list[int]:
    if buckets <= 0:
        return []
    padded = f"^{word}$"
    seen: list[int] = []
    for index in range(len(padded) - 2):
        token = 1 + (fnv1a(padded[index:index + 3]) % buckets)
        if token not in seen:
            seen.append(token)
    return seen


def tokenise(prompt: str, lookup: dict[str, int], buckets: int) -> list[int]:
    words = [word for word in "".join(c if c.isalnum() else " " for c in prompt.lower()).split() if len(word) >= 2]
    tokens: list[int] = []
    for word in words:
        if len(tokens) >= 16:
            break
        known = lookup.get(word)
        if known is not None:
            tokens.append(known)
            continue
        pieces = subword_ids(word, buckets)
        if pieces:
            tokens.extend(pieces[: max(1, 16 - len(tokens))])
        else:
            tokens.append(0)
    if not tokens:
        tokens.append(0)
    return tokens[:16]


# ---------------------------------------------------------------- MLP (app layout)

def load_mlp(path: str):
    model = json.load(open(path, encoding="utf8"))
    raw = base64.b64decode(model["weights"])
    weights = np.frombuffer(raw[: len(raw) - len(raw) % 4], dtype="<f4")
    heads = model.get("heads") or [{"style": "smooth", "grid": model["grid"], "colourGrid": model["colourGrid"]}]
    head = next(item for item in heads if item["style"] == "smooth")
    output = head["grid"] ** 3 + head["colourGrid"] ** 3 * 3
    cursor = 0
    layout = {"embedding": cursor}
    cursor += len(model["vocab"]) * model["embed"]
    layout["attention"] = cursor
    residual_arch = model.get("arch") == "attn-residual"
    if residual_arch:
        cursor += model["embed"] + 1
    layout["w1"] = cursor
    cursor += model["embed"] * model["hidden"] + model["hidden"]
    layout["fc2"] = cursor
    if residual_arch:
        cursor += model["hidden"] * model["hidden"] + model["hidden"]
    heads_at: dict[str, tuple[int, int]] = {}
    for item in heads:
        size = item["grid"] ** 3 + item["colourGrid"] ** 3 * 3
        heads_at[item["style"]] = (cursor, cursor + model["hidden"] * size)
        cursor += model["hidden"] * size + size
    layout["image"] = cursor
    channels = (model.get("image") or {}).get("channels", 1)
    image_cells = model["image"]["size"] ** 2 * channels if model.get("image") else 0
    layout["texture"] = cursor + (image_cells * model["hidden"] + model["hidden"] if model.get("image") else 0)
    return {
        "model": model,
        "weights": weights,
        "layout": layout,
        "heads": heads_at,
        "residual": residual_arch,
        "output": output,
        "image_cells": image_cells,
        "lookup": {word: position for position, word in enumerate(model["vocab"])},
    }


def mlp_logits(loaded, tokens: list[int], image: np.ndarray | None, head: str = "smooth") -> np.ndarray:
    model, all_w, layout = loaded["model"], loaded["weights"], loaded["layout"]
    hidden, embed = model["hidden"], model["embed"]
    style_w, style_b = loaded["heads"][head]

    ids = [token for token in tokens if token > 0] or [0]
    if loaded["residual"]:
        scale = all_w[layout["attention"]: layout["attention"] + embed].astype(np.float32)
        bias = float(all_w[layout["attention"] + embed])
        scores = np.array([bias + float(np.dot(all_w[layout["embedding"] + token * embed:
                                                    layout["embedding"] + token * embed + embed], scale))
                           for token in ids], dtype=np.float32)
        weights = np.exp(scores - scores.max())
        weights /= weights.sum()
        pooled = np.zeros(embed, dtype=np.float32)
        for weight, token in zip(weights, ids):
            pooled += all_w[layout["embedding"] + token * embed: layout["embedding"] + token * embed + embed] * weight
    else:
        pooled = np.zeros(embed, dtype=np.float32)
        for token in tokens:
            pooled += all_w[layout["embedding"] + token * embed: layout["embedding"] + token * embed + embed]
        pooled /= max(1, len(tokens))

    units = np.maximum(
        all_w[layout["w1"] + embed * hidden: layout["w1"] + embed * hidden + hidden]
        + all_w[layout["w1"]: layout["w1"] + embed * hidden].reshape(hidden, embed) @ pooled,
        0,
    ).astype(np.float32)
    if loaded["residual"]:
        correction = np.maximum(
            all_w[layout["fc2"] + hidden * hidden: layout["fc2"] + hidden * hidden + hidden]
            + all_w[layout["fc2"]: layout["fc2"] + hidden * hidden].reshape(hidden, hidden) @ units,
            0,
        )
        units += correction

    if image is not None and loaded["image_cells"] and image.size == loaded["image_cells"]:
        cells = loaded["image_cells"]
        units += all_w[layout["image"] + hidden * cells: layout["image"] + hidden * cells + hidden] \
            + all_w[layout["image"]: layout["image"] + hidden * cells].reshape(hidden, cells) @ image
    # The texture (360° colour) branch is deliberately skipped: it is optional in the app and
    # the held-out corpus only carries geometry, so both models are compared on text + image.
    return (all_w[style_b: style_b + loaded["output"]]
            + all_w[style_w: style_w + hidden * loaded["output"]].reshape(loaded["output"], hidden) @ units)


# ---------------------------------------------------------------- evaluation

def occupancy_iou(predicted: np.ndarray, truth: np.ndarray) -> float:
    predicted = np.asarray(predicted).reshape(-1)
    truth = np.asarray(truth).reshape(-1)
    hit = np.logical_and(predicted, truth).sum()
    union = np.logical_or(predicted, truth).sum()
    return float(hit / union) if union else 1.0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mlp", default=DEFAULT_MLP)
    parser.add_argument("--unet", default=DEFAULT_UNET)
    parser.add_argument("--limit", type=int, default=0, help="evaluate only the first N held-out scenes")
    parser.add_argument("--threads", type=int, default=max(1, (os.cpu_count() or 4) - 2))
    args = parser.parse_args()

    torch.set_num_threads(args.threads)
    try:
        torch.set_num_interop_threads(1)
    except (RuntimeError, ValueError):
        pass

    occupancy, _colour, texts, _tokeniser = build_dataset(
        os.path.join(os.environ.get("LOCALAPPDATA", "."), "StudioForge", "trainer", "scenes_cache.npz"), 1,
    )
    rng = np.random.default_rng(1234)
    split = rng.permutation(len(occupancy))
    val_size = min(max(4, int(round(len(occupancy) * 0.05))), max(1, len(occupancy) // 5), 512)
    val_indices = split[:val_size]
    if args.limit:
        val_indices = val_indices[: args.limit]
    print(f"held-out scenes {len(val_indices):,} of {len(occupancy):,}", flush=True)

    loaded = load_mlp(args.mlp)
    print(f"MLP: {loaded['model'].get('arch', 'v3')} step {loaded['model'].get('meta', {}).get('steps')}", flush=True)
    saved = torch.load(args.unet, map_location="cpu", weights_only=False)
    import train_unet
    grid = train_unet.set_grid(int(saved.get("grid", 32)))
    if grid != 32:
        raise SystemExit("eval_models compares the 32³ MLP ensemble; use eval_text_iou.py for a 64³ checkpoint")
    unet = SpatialModel(grid=grid)
    unet.load_state_dict(saved["model"])
    unet.eval()
    print(f"U-Net: step {saved.get('step'):,} recorded image IoU {saved.get('imageIou', 0):.4f}", flush=True)

    scores = {"mlp": [], "unet": [], "mean": [], "mean25": [], "mean35": [], "mean40": []}
    with torch.no_grad():
        for position, scene in enumerate(val_indices.tolist()):
            truth = occupancy[scene].astype(bool)
            image = data.image_input(occupancy[scene], GRID, 3).astype(np.float32)
            tokens = tokenise(texts[scene], loaded["lookup"], loaded["model"].get("subwords", 0))
            mlp = 1.0 / (1.0 + np.exp(-mlp_logits(loaded, tokens, image)[: GRID ** 3]))
            padded = torch.zeros(1, 16, dtype=torch.long)
            padded[0, : len(tokens)] = torch.tensor(tokens, dtype=torch.long)
            logits, _ = unet(
                padded, torch.from_numpy(image).reshape(1, 3, GRID, GRID), apply_coarse=False
            )
            net = torch.sigmoid(logits).reshape(-1).numpy()
            scores["mlp"].append(occupancy_iou(mlp > 0.5, truth))
            scores["unet"].append(occupancy_iou(net > 0.5, truth))
            scores["mean"].append(occupancy_iou((mlp + net) / 2 > 0.5, truth))
            scores["mean25"].append(occupancy_iou(0.25 * mlp + 0.75 * net > 0.5, truth))
            scores["mean35"].append(occupancy_iou(0.35 * mlp + 0.65 * net > 0.5, truth))
            scores["mean40"].append(occupancy_iou(0.40 * mlp + 0.60 * net > 0.5, truth))
            if (position + 1) % 50 == 0:
                print(f"  {position + 1}/{len(val_indices)}", flush=True)

    print("\nheld-out occupancy IoU (front/right/rear silhouettes + prompt):")
    for name, values in scores.items():
        mean = float(np.mean(values))
        deviation = float(np.std(values) / max(1, len(values)) ** 0.5)
        print(f"  {name:8s} {mean:.4f} ± {deviation:.4f}")
    best = max(scores, key=lambda key: float(np.mean(scores[key])))
    print(f"\nbest: {best} at {np.mean(scores[best]):.4f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
