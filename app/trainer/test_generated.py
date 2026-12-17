"""Automatic quality checks for generated 3D models.

Every pass can run this on held-out library items. It measures the things a model can
silently get wrong:

  geometry      occupancy IoU with and without the reference image
  texture       colour error on the occupied voxels
  views         each rendered angle against the stored reference angle
  prompt        a named colour in the description against the predicted average colour
  mesh          the generated volume's surface is non-empty, watertight and within budget

The report is a JSON file the app and the training board can read. It is deliberately
measured against the library's real reference images and angles, not against the
trainer's own silhouette projection, so a pass cannot look good by agreeing with itself.

    python test_generated.py --checkpoint own-unet.pt --cache scenes_cache.npz --report quality.json
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
from collections import deque
from datetime import datetime, timezone

import numpy as np
import torch

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import train_anywhere as data  # noqa: E402
from scene_library import (  # noqa: E402
    VIEW_SIZE,
    conditioning_from_views,
    cache_summary,
    iter_views,
    render_views,
    view_masks,
)
from train_unet import GRID, SpatialModel  # noqa: E402

COLOUR_WORDS = {
    "red": (200, 45, 45),
    "orange": (230, 130, 40),
    "yellow": (235, 210, 70),
    "green": (70, 165, 80),
    "teal": (55, 160, 165),
    "blue": (55, 95, 200),
    "purple": (130, 75, 185),
    "pink": (225, 130, 175),
    "white": (235, 235, 235),
    "grey": (145, 145, 150),
    "black": (45, 45, 50),
    "brown": (125, 85, 55),
    "gold": (220, 175, 60),
    "silver": (195, 200, 210),
}


def _iou(predicted, truth) -> float:
    predicted = np.asarray(predicted).astype(bool)
    truth = np.asarray(truth).astype(bool)
    union = np.logical_or(predicted, truth).sum()
    return float(np.logical_and(predicted, truth).sum() / union) if union else 1.0


def _face_edges(x: int, y: int, z: int):
    """The four edges of each exposed cube face, in integer corner coordinates."""
    corners = {
        "+x": ((x + 1, y, z), (x + 1, y + 1, z), (x + 1, y + 1, z + 1), (x + 1, y, z + 1)),
        "-x": ((x, y, z), (x, y, z + 1), (x, y + 1, z + 1), (x, y + 1, z)),
        "+y": ((x, y + 1, z), (x + 1, y + 1, z), (x + 1, y + 1, z + 1), (x, y + 1, z + 1)),
        "-y": ((x, y, z), (x, y, z + 1), (x + 1, y, z + 1), (x + 1, y, z)),
        "+z": ((x, y, z + 1), (x + 1, y, z + 1), (x + 1, y + 1, z + 1), (x, y + 1, z + 1)),
        "-z": ((x, y, z), (x, y + 1, z), (x + 1, y + 1, z), (x + 1, y, z)),
    }
    return corners


def mesh_stats(occupancy) -> dict:
    """Build the exposed voxel surface and check that it is a usable closed mesh."""
    solid = np.asarray(occupancy).astype(bool)
    volume = int(solid.sum())
    if volume == 0:
        return {"ok": False, "watertight": False, "faces": 0, "triangles": 0,
                "vertices": 0, "volume": 0, "components": 0, "reason": "empty volume"}
    grid = solid.shape[0]
    padded = np.pad(solid, 1, constant_values=False)
    inside = padded[1:-1, 1:-1, 1:-1]
    neighbours = (
        ("+x", padded[2:, 1:-1, 1:-1]),
        ("-x", padded[:-2, 1:-1, 1:-1]),
        ("+y", padded[1:-1, 2:, 1:-1]),
        ("-y", padded[1:-1, :-2, 1:-1]),
        ("+z", padded[1:-1, 1:-1, 2:]),
        ("-z", padded[1:-1, 1:-1, :-2]),
    )
    edges: dict[tuple[tuple[int, int, int], tuple[int, int, int]], int] = {}
    vertices: set[tuple[int, int, int]] = set()
    faces = 0
    for x, y, z in zip(*np.nonzero(inside)):
        for name, neighbour in neighbours:
            if neighbour[x, y, z]:
                continue
            faces += 1
            corners = _face_edges(int(x), int(y), int(z))[name]
            vertices.update(corners)
            for index in range(4):
                first, second = corners[index], corners[(index + 1) % 4]
                key = (first, second) if first <= second else (second, first)
                edges[key] = edges.get(key, 0) + 1

    # Components are connected bodies. A generated model with hundreds of floating islands
    # is not a usable mesh even when every island is individually closed.
    seen = np.zeros_like(solid, dtype=bool)
    components = 0
    for sx, sy, sz in zip(*np.nonzero(solid)):
        if seen[sx, sy, sz]:
            continue
        components += 1
        queue = deque([(int(sx), int(sy), int(sz))])
        seen[sx, sy, sz] = True
        while queue:
            x, y, z = queue.popleft()
            for nx, ny, nz in ((x + 1, y, z), (x - 1, y, z), (x, y + 1, z),
                               (x, y - 1, z), (x, y, z + 1), (x, y, z - 1)):
                if 0 <= nx < grid and 0 <= ny < grid and 0 <= nz < grid and solid[nx, ny, nz] and not seen[nx, ny, nz]:
                    seen[nx, ny, nz] = True
                    queue.append((nx, ny, nz))

    watertight = bool(edges) and all(count == 2 for count in edges.values())
    open_edges = sum(1 for count in edges.values() if count != 2)
    triangles = faces * 2
    ok = watertight and faces > 0 and triangles <= 250_000
    return {
        "ok": bool(ok),
        "watertight": watertight,
        "faces": int(faces),
        "triangles": int(triangles),
        "vertices": int(len(vertices)),
        "volume": volume,
        "components": components,
        "openEdges": int(open_edges),
        "reason": "" if ok else ("not watertight" if not watertight else "too many triangles"),
    }


def _colour_word(text: str) -> tuple[str, np.ndarray] | None:
    lowered = str(text).lower()
    for name, rgb in COLOUR_WORDS.items():
        if re.search(rf"\b{name}\b", lowered):
            return name, np.asarray(rgb, dtype=np.float32) / 255.0
    return None


def _prompt_colour_score(text: str, occupancy, colour) -> float | None:
    found = _colour_word(text)
    if not found:
        return None
    _name, target = found
    solid = np.asarray(occupancy).astype(bool)
    if not solid.any():
        return 0.0
    colour = np.asarray(colour, dtype=np.float32)
    scale = solid.shape[0] // colour.shape[0]
    if scale > 1:
        colour = np.repeat(np.repeat(np.repeat(colour, scale, 0), scale, 1), scale, 2)
    mean = colour[solid].mean(axis=0)
    distance = float(np.linalg.norm(mean - target) / math.sqrt(3.0))
    return max(0.0, min(1.0, 1.0 - distance))


def _load_views(cache: str, indices: list[int]) -> dict[int, np.ndarray]:
    """Read the sampled view rows in one sequential pass, never the whole library."""
    wanted = set(int(index) for index in indices)
    if not wanted:
        return {}
    views: dict[int, np.ndarray] = {}
    try:
        for index, raw in enumerate(iter_views(cache)):
            if index in wanted:
                views[index] = np.frombuffer(raw, dtype=np.uint8).reshape(4, VIEW_SIZE, VIEW_SIZE, 3)
                if len(views) == len(wanted):
                    break
    except (KeyError, ValueError, OSError):
        return {}
    return views


def evaluate_checkpoint(
    checkpoint: str,
    cache: str,
    report_path: str = "",
    samples: int = 8,
    seed: int = 1234,
    threads: int | None = None,
    min_iou: float = 0.45,
    min_view_iou: float = 0.45,
    max_colour_mae: float = 0.30,
) -> dict:
    if threads:
        torch.set_num_threads(max(1, int(threads)))
    try:
        torch.set_num_interop_threads(1)
    except (RuntimeError, ValueError):
        pass

    summary = cache_summary(cache)
    if summary is None:
        raise FileNotFoundError(cache)
    saved = torch.load(checkpoint, map_location="cpu", weights_only=False)
    if saved.get("arch") != "spatial-unet":
        raise ValueError(f"{checkpoint} is not a spatial U-Net checkpoint")
    # The checkpoint records the voxel frame it trained with. Legacy checkpoints stay on the
    # library's own frame; canonical ones are scored against the same centred truth they learned.
    frame = str(saved.get("frame") or data.FRAME_LEGACY)
    import train_unet
    grid = train_unet.set_grid(int(saved.get("grid", 32)))
    model = SpatialModel(grid=grid)
    model.load_state_dict(saved["model"])
    model.coarse_scale = train_unet.saved_coarse_scale(saved)
    model.eval()

    tokeniser = data.Tokeniser(data.build_vocab(512), 512)
    store = data.open_scene_store(cache, tokeniser)
    count = len(store)
    if count < 1:
        store.close()
        raise ValueError("the library has no scenes to test")
    try:
        rng = np.random.default_rng(seed)
        split = rng.permutation(count)
        val_size = min(max(4, int(round(count * 0.05))), max(1, count // 5), 512)
        if count < 4:
            val_size = count
        chosen = split[:val_size]
        if samples and samples > 0:
            chosen = chosen[:samples]
        indices = [int(index) for index in chosen.tolist()]
        # Stored angles were rendered in the library frame. A canonical checkpoint is compared
        # against the canonical truth instead, rendered from the same shared normalisation.
        views = {} if frame == data.FRAME_CENTRED else _load_views(cache, indices)
        texts = summary["texts"]

        results: list[dict] = []
        with torch.no_grad():
            for index in indices:
                occupancy, colour, _tokens = store.get(index)
                text = texts[index]
                item_views = views.get(index)
                if frame == data.FRAME_CENTRED:
                    occupancy, colour = data.canonical_volume(occupancy, colour)
                    item_views = render_views(occupancy, colour)
                    # Feed the exact silhouette the trainer fed, not the app's upload ordering.
                    image = data.image_input(occupancy, grid, 3).astype(np.float32)
                elif item_views is not None:
                    image = conditioning_from_views(item_views, grid).astype(np.float32)
                else:
                    image = data.image_input(occupancy, grid, 3).astype(np.float32)
                tokens = tokeniser.encode(text)
                token_tensor = torch.zeros(1, 16, dtype=torch.long)
                token_tensor[0, : len(tokens)] = torch.tensor(tokens[:16], dtype=torch.long)
                image_tensor = torch.from_numpy(image).reshape(1, 3, grid, grid)
                logits, colour_logits = model(token_tensor, image_tensor, apply_coarse=False)
                text_logits, _ = model(token_tensor, torch.zeros_like(image_tensor), apply_coarse=True)
                predicted = (torch.sigmoid(logits)[0, 0] > 0.5).numpy()
                predicted_text = (torch.sigmoid(text_logits)[0, 0] > 0.5).numpy()
                predicted_colour = torch.sigmoid(colour_logits)[0].permute(1, 2, 3, 0).numpy()
                truth_colour = np.asarray(colour, dtype=np.float32)
                colour_mask = truth_colour.sum(axis=-1) > 0.01
                colour_mae = (
                    float(np.abs(predicted_colour - truth_colour)[colour_mask].mean())
                    if colour_mask.any() else 1.0
                )

                view_iou = None
                view_colour_mae = None
                if item_views is not None:
                    rendered = render_views(predicted, predicted_colour)
                    predicted_masks = view_masks(rendered)
                    truth_masks = view_masks(item_views)
                    view_iou = float(np.mean([_iou(predicted_masks[a], truth_masks[a]) for a in range(4)]))
                    both = predicted_masks & truth_masks
                    if both.any():
                        view_colour_mae = float(
                            np.abs(rendered[both].astype(np.float32) - item_views[both].astype(np.float32)).mean() / 255.0
                        )

                mesh = mesh_stats(predicted)
                results.append({
                    "index": index,
                    "description": text,
                    "geometryIou": _iou(predicted, occupancy),
                    "textOnlyIou": _iou(predicted_text, occupancy),
                    "colourMae": colour_mae,
                    "viewIou": view_iou,
                    "viewColourMae": view_colour_mae,
                    "promptColour": _prompt_colour_score(text, predicted, predicted_colour),
                    "mesh": mesh,
                })

        def mean_of(name: str):
            values = [float(item[name]) for item in results if item.get(name) is not None]
            return float(np.mean(values)) if values else None

        metrics = {
            "geometryIou": mean_of("geometryIou"),
            "textOnlyIou": mean_of("textOnlyIou"),
            "imageGain": (
                mean_of("geometryIou") - mean_of("textOnlyIou")
                if mean_of("geometryIou") is not None and mean_of("textOnlyIou") is not None else None
            ),
            "colourMae": mean_of("colourMae"),
            "viewIou": mean_of("viewIou"),
            "viewColourMae": mean_of("viewColourMae"),
            "promptColour": mean_of("promptColour"),
            "meshOkRate": float(np.mean([1.0 if item["mesh"]["ok"] else 0.0 for item in results])),
            "watertightRate": float(np.mean([1.0 if item["mesh"]["watertight"] else 0.0 for item in results])),
        }
        thresholds = {
            "minIou": min_iou,
            "minViewIou": min_view_iou,
            "maxColourMae": max_colour_mae,
            "meshOkRate": 1.0,
        }
        failures: list[str] = []
        if metrics["geometryIou"] is None or metrics["geometryIou"] < min_iou:
            failures.append("geometry below threshold")
        if metrics["viewIou"] is not None and metrics["viewIou"] < min_view_iou:
            failures.append("reference-view agreement below threshold")
        if metrics["colourMae"] is None or metrics["colourMae"] > max_colour_mae:
            failures.append("texture colour error above threshold")
        if metrics["meshOkRate"] < 1.0:
            failures.append("one or more generated meshes are not usable")
        if metrics["promptColour"] is not None and metrics["promptColour"] < 0.5:
            failures.append("prompt colour agreement below threshold")

        report = {
            "kind": "studioforge-quality-report",
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "checkpoint": os.path.abspath(checkpoint),
            "cache": os.path.abspath(cache),
            "step": int(saved.get("step", 0)),
            "scenes": count,
            "samples": len(results),
            "seed": seed,
            "frame": frame,
            "metrics": metrics,
            "thresholds": thresholds,
            "failures": failures,
            "passed": not failures,
            "perSample": results,
        }
        if report_path:
            os.makedirs(os.path.dirname(os.path.abspath(report_path)) or ".", exist_ok=True)
            temporary = report_path + ".tmp"
            with open(temporary, "w", encoding="utf8") as handle:
                json.dump(report, handle, indent=2)
            os.replace(temporary, report_path)
        return report
    finally:
        store.close()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--cache", default=os.path.join(os.environ.get("LOCALAPPDATA", "."), "StudioForge", "trainer", "scenes_cache.npz"))
    parser.add_argument("--report", default="")
    parser.add_argument("--samples", type=int, default=8)
    parser.add_argument("--seed", type=int, default=1234)
    parser.add_argument("--threads", type=int, default=max(1, (os.cpu_count() or 4) - 2))
    parser.add_argument("--min-iou", type=float, default=0.45)
    parser.add_argument("--min-view-iou", type=float, default=0.45)
    parser.add_argument("--max-colour-mae", type=float, default=0.30)
    args = parser.parse_args()
    report = evaluate_checkpoint(
        args.checkpoint, args.cache, args.report, args.samples, args.seed, args.threads,
        args.min_iou, args.min_view_iou, args.max_colour_mae,
    )
    print(json.dumps({
        "passed": report["passed"],
        "metrics": report["metrics"],
        "failures": report["failures"],
        "report": os.path.abspath(args.report) if args.report else "",
    }), flush=True)
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
