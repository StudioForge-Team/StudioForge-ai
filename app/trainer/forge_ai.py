"""Build StudioForge training scenes from Roblox places and toolbox models.

The collector in `electron/forgeData.ts` reads .rbxl, .rbxlx, .rbxm and .rbxmx files
and writes a small JSON scene list. This script turns each scene into the same
32³ or 64³ occupancy/colour pack the 3D trainer already learns from. A pack is
written straight into the app's training-data folder, so the normal quality gate,
corpus merge and training loop handle it. No network is used.

Usage:
  python trainer/forge_ai.py --extract scenes.json --out pack.npz
  python trainer/forge_ai.py --self-test

The extract format is intentionally small:
  {"source": "tree.rbxm", "scenes": [
    {"name": "Oak Tree", "parts": [
      {"position": [0, 4, 0], "size": [2, 8, 2],
       "rotation": [[1,0,0],[0,1,0],[0,0,1]],
       "color": [0.35, 0.22, 0.12], "shape": "Block"}]}
  ]}
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import tempfile

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from import_training_data import save_scenes  # noqa: E402
from scene_library import render_views  # noqa: E402

# These words already exist in the app's 606-token vocabulary. Unknown words are still
# tokenised by sub-word buckets, but a clean caption gives the text branch a better signal.
COLOUR_NAMES = {
    (0.78, 0.18, 0.18): "red", (0.90, 0.51, 0.16): "orange",
    (0.92, 0.82, 0.27): "yellow", (0.27, 0.65, 0.31): "green",
    (0.22, 0.63, 0.65): "teal", (0.22, 0.37, 0.78): "blue",
    (0.51, 0.29, 0.73): "purple", (0.88, 0.51, 0.69): "pink",
    (0.92, 0.92, 0.92): "white", (0.57, 0.57, 0.59): "grey",
    (0.18, 0.18, 0.20): "black", (0.49, 0.33, 0.22): "brown",
    (0.86, 0.69, 0.24): "gold", (0.76, 0.78, 0.82): "silver",
}
SHAPE_WORDS = (
    ("tree", "tree"), ("rock", "rock"), ("crate", "crate"), ("barrel", "barrel"),
    ("table", "table"), ("chair", "chair"), ("lamp", "lamp"), ("tower", "tower"),
    ("statue", "statue"), ("robot", "robot"), ("car", "car"), ("boat", "boat"),
    ("sword", "sword"), ("shield", "shield"), ("house", "house"), ("bridge", "bridge"),
    ("fence", "fence"), ("wall", "wall"), ("door", "door"), ("stair", "stair"),
    ("ladder", "ladder"), ("sign", "sign"), ("chest", "chest"), ("gem", "gem"),
    ("coin", "coin"), ("key", "key"), ("book", "book"), ("flower", "flower"),
    ("mushroom", "mushroom"), ("cactus", "cactus"), ("pumpkin", "pumpkin"),
)
MAX_PARTS_PER_SCENE = 450
MIN_PARTS_PER_SCENE = 3
MAX_EXTENT_PARTS = 2_500


def _vec3(value, fallback=(0.0, 0.0, 0.0)) -> tuple[float, float, float]:
    if isinstance(value, (list, tuple)) and len(value) >= 3:
        try:
            return (float(value[0]), float(value[1]), float(value[2]))
        except (TypeError, ValueError):
            pass
    return tuple(float(v) for v in fallback)


def _matrix(value) -> np.ndarray:
    default = np.eye(3, dtype=np.float32)
    if not isinstance(value, (list, tuple)) or len(value) < 3:
        return default
    try:
        matrix = np.asarray(value[:3], dtype=np.float32)
        if matrix.shape != (3, 3) or not np.isfinite(matrix).all():
            return default
        return matrix
    except (TypeError, ValueError):
        return default


def _colour(value) -> tuple[float, float, float]:
    rgb = _vec3(value, (0.62, 0.62, 0.62))
    return tuple(max(0.0, min(1.0, channel)) for channel in rgb)


def _colour_name(rgb: tuple[float, float, float]) -> str:
    best, distance = "grey", 99.0
    for sample, name in COLOUR_NAMES.items():
        value = sum((a - b) ** 2 for a, b in zip(sample, rgb)) ** 0.5
        if value < distance:
            best, distance = name, value
    return best


def _caption(name: str, rgb: tuple[float, float, float], parts: int) -> str:
    raw = " ".join(str(name or "").replace("_", " ").split()).strip()
    lowered = raw.lower()
    noun = next((word for key, word in SHAPE_WORDS if key in lowered), "")
    if not noun:
        # A model often has a descriptive name. Keep one short alphabetic word if it is
        # meaningful; otherwise describe the colour and size instead of a file hash.
        words = [word for word in __import__("re").findall(r"[a-z]{3,}", lowered)
                 if word not in {"model", "part", "mesh", "union", "toolbox", "roblox", "copy"}]
        noun = words[0] if words else "model"
    size_word = "small" if parts < 8 else "large" if parts > 60 else ""
    return " ".join(part for part in ("a", size_word, _colour_name(rgb), noun) if part)


def _scene_centre_and_scale(parts: list[dict], grid: int) -> tuple[np.ndarray, float]:
    points = []
    for part in parts:
        position = np.asarray(part["position"], dtype=np.float32)
        size = np.asarray(part["size"], dtype=np.float32)
        rotation = np.asarray(part["rotation"], dtype=np.float32)
        corners = np.array([
            [x, y, z] for x in (-0.5, 0.5) for y in (-0.5, 0.5) for z in (-0.5, 0.5)
        ], dtype=np.float32)
        corners = (corners * size) @ rotation.T + position
        points.append(corners)
    cloud = np.concatenate(points, axis=0)
    minimum = cloud.min(axis=0)
    maximum = cloud.max(axis=0)
    centre = (minimum + maximum) * 0.5
    extent = float(np.max(maximum - minimum))
    if not math.isfinite(extent) or extent <= 1e-6:
        return centre, 1.0
    # Keep a little margin so thin tips are not clipped by the outermost voxel centre.
    return centre, (grid - 1) / (extent * 1.06)


def voxelize(scene: dict, grid: int) -> tuple[np.ndarray, np.ndarray, str] | None:
    parts = scene.get("parts")
    if not isinstance(parts, list):
        return None
    cleaned = []
    for raw in parts:
        if not isinstance(raw, dict):
            continue
        try:
            position = np.asarray(_vec3(raw.get("position")), dtype=np.float32)
            size = np.asarray(_vec3(raw.get("size"), (1.0, 1.0, 1.0)), dtype=np.float32)
            if not np.isfinite(size).all() or np.any(size <= 0.02):
                continue
            # Rooms, baseplates and terrain boxes are hundreds of studs wide. They dominate
            # the normalisation and teach one flat slab, so drop obvious floor plates.
            if float(np.max(size)) > 300.0:
                continue
            cleaned.append({
                "position": position,
                "size": size,
                "rotation": _matrix(raw.get("rotation")),
                "color": _colour(raw.get("color")),
            })
        except (TypeError, ValueError):
            continue
    if len(cleaned) < MIN_PARTS_PER_SCENE or len(cleaned) > MAX_EXTENT_PARTS:
        return None

    centre, scale = _scene_centre_and_scale(cleaned, grid)
    occupancy = np.zeros((grid, grid, grid), dtype=bool)
    colours = np.zeros((grid, grid, grid, 3), dtype=np.float32)
    # Work in voxel-centre coordinates. Testing each part's oriented box needs no expensive
    # triangle rasteriser and reproduces the blocky Roblox silhouette the trainer expects.
    coordinates = (np.arange(grid, dtype=np.float32) - (grid - 1) * 0.5) / scale
    for part in cleaned:
        rotation = part["rotation"]
        local_size = part["size"] * 0.5
        position = (part["position"] - centre) / scale
        # A part's world centre is in scaled coordinates. Build a local-space test volume
        # around its max extent, then test only those voxels.
        radius = float(np.max(local_size)) + 1.0
        lower = np.floor(position + (grid - 1) * 0.5 - radius).astype(int)
        upper = np.ceil(position + (grid - 1) * 0.5 + radius).astype(int)
        lower = np.maximum(lower, 0)
        upper = np.minimum(upper, grid - 1)
        if np.any(upper < lower):
            continue
        xs = coordinates[lower[0]:upper[0] + 1]
        ys = coordinates[lower[1]:upper[1] + 1]
        zs = coordinates[lower[2]:upper[2] + 1]
        if xs.size == 0 or ys.size == 0 or zs.size == 0:
            continue
        gx, gy, gz = np.meshgrid(xs, ys, zs, indexing="ij")
        delta = np.stack((gx - position[0], gy - position[1], gz - position[2]), axis=-1)
        local = delta @ rotation
        inside = (
            (np.abs(local[..., 0]) <= local_size[0])
            & (np.abs(local[..., 1]) <= local_size[1])
            & (np.abs(local[..., 2]) <= local_size[2])
        )
        target = occupancy[lower[0]:upper[0] + 1, lower[1]:upper[1] + 1, lower[2]:upper[2] + 1]
        target |= inside
        paint = colours[lower[0]:upper[0] + 1, lower[1]:upper[1] + 1, lower[2]:upper[2] + 1]
        paint[inside] = part["color"]

    if occupancy.sum() < 8:
        return None
    # A completely solid scene is usually a baseplate or a failed import, not a prop.
    if occupancy.mean() > 0.94:
        return None
    scene_name = str(scene.get("name") or "Roblox model")
    average = colours[occupancy].mean(axis=0) if occupancy.any() else (0.62, 0.62, 0.62)
    return occupancy, colours, _caption(scene_name, tuple(float(v) for v in average), len(cleaned))


def build(extract_path: str, out_path: str, grid: int = 32) -> dict:
    with open(extract_path, encoding="utf8") as handle:
        payload = json.load(handle)
    scenes = payload.get("scenes") if isinstance(payload, dict) else None
    if not isinstance(scenes, list):
        raise ValueError("the extract has no scenes list")
    occupied, colours, texts, ids = [], [], [], []
    source = str(payload.get("source") or os.path.basename(extract_path))
    # The basename is not unique. Two folders can each contain chair.rbxm; the source id
    # keeps both, otherwise the corpus merge silently drops the second set.
    source_id = str(payload.get("sourceId") or source)
    # Match the parser's per-file assembly limit. A large place can legitimately contain
    # thousands of models, and silently dropping most of them made repeated imports lie.
    for index, scene in enumerate(scenes[:5_000]):
        if not isinstance(scene, dict):
            continue
        result = voxelize(scene, grid)
        if result is None:
            continue
        occ, col, caption = result
        occupied.append(occ)
        colours.append(col)
        texts.append(caption)
        identity = f"forge:{source_id}:{scene.get('name') or index}:{index}"
        ids.append(identity)
    if not occupied:
        raise ValueError("no scene passed the Forge quality checks (need 3–2500 real parts)")
    occ = np.stack(occupied)
    col = np.stack(colours)
    views = np.stack([render_views(occ[index], col[index]) for index in range(len(occ))])
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    save_scenes(out_path, occ, col, texts, ids=ids, views=views)
    return {
        "ok": True,
        "file": os.path.abspath(out_path),
        "source": source,
        "scenes": len(texts),
        "grid": grid,
        "captions": texts[:8],
    }


def _merge_compatibility_test(folder: str) -> None:
    """Regression: a 16³-colour cache must accept two 32³-colour Forge packs.

    The app's bundled cache stores colour at 16³ because the U-Net colour head is half
    the occupancy grid. Forge scenes are authored at 32³. Copying those rows under a
    16³ colour header corrupts the cache; this test catches that before a training run.
    """
    from import_training_data import merge  # imported here so the self-test stays standalone

    old = os.path.join(folder, "old-cache.npz")
    occ = np.zeros((2, 32, 32, 32), dtype=bool)
    occ[0, 8:24, 8:24, 8:24] = True
    occ[1, 10:22, 6:26, 10:22] = True
    colour = np.full((2, 16, 16, 16, 3), 0.4, dtype=np.float16)
    views = np.stack([render_views(occ[index], colour[index]) for index in range(2)])
    np.savez_compressed(
        old,
        occ=np.packbits(occ.reshape(2, -1).astype(np.uint8), axis=1),
        col=colour,
        texts=np.array(["old one", "old two"]),
        ids=np.array(["old:1", "old:2"]),
        views=np.asarray(views, dtype=np.uint8),
        shape=np.array(occ.shape),
        packed=np.array([1]),
    )
    for index, name in enumerate(("merge one", "merge two")):
        extract = os.path.join(folder, f"merge-{index}.json")
        pack = os.path.join(folder, f"merge-{index}.npz")
        scene = {
            "name": name,
            "parts": [
                {"position": [0, 4, 0], "size": [2, 8, 2], "color": [0.3, 0.2, 0.1]},
                {"position": [1, 9, 0], "size": [6, 5, 6], "color": [0.2, 0.6, 0.3]},
                {"position": [3, 1, 1], "size": [3, 2, 3], "color": [0.5, 0.5, 0.5]},
            ],
        }
        with open(extract, "w", encoding="utf8") as handle:
            json.dump({"source": f"merge-{index}.rbxm", "sourceId": f"merge-{index}", "scenes": [scene]}, handle)
        build(extract, pack, 32)
        result = merge(old, pack)
        if result.get("added") != 1:
            raise AssertionError(f"merge {index} added {result.get('added')}, expected 1")
    with np.load(old, allow_pickle=False) as merged:
        if tuple(merged["col"].shape[1:]) != (16, 16, 16, 3):
            raise AssertionError(f"merged colour shape changed: {merged['col'].shape}")
        if merged["occ"].shape[0] != 4 or merged["col"].shape[0] != 4:
            raise AssertionError("merged cache does not have four scenes")


def self_test() -> int:
    # A small Roblox-style oak: a trunk, a crown and a rock. It exercises transforms,
    # colours, normalisation, scene quality and the same NPZ writer the app uses.
    scene = {
        "name": "Oak Tree",
        "parts": [
            {"position": [0, 5, 0], "size": [2, 10, 2], "color": [0.35, 0.22, 0.12]},
            {"position": [0, 11, 0], "size": [9, 6, 9], "color": [0.25, 0.62, 0.28]},
            {"position": [3, 1, 1], "size": [3, 2, 3], "color": [0.55, 0.55, 0.57]},
        ],
    }
    with tempfile.TemporaryDirectory(prefix="studioforge-forge-") as folder:
        extract = os.path.join(folder, "scenes.json")
        output = os.path.join(folder, "forge-pack.npz")
        with open(extract, "w", encoding="utf8") as handle:
            json.dump({"source": "self-test.rbxm", "scenes": [scene]}, handle)
        result = build(extract, output, 32)
        with np.load(output, allow_pickle=False) as summary:
            if summary["occ"].shape[0] != 1 or summary["col"].shape[0] != 1:
                raise AssertionError("the self-test pack has the wrong row count")
        if not result["captions"] or "tree" not in result["captions"][0]:
            raise AssertionError(f"unexpected caption: {result['captions']}")
        _merge_compatibility_test(folder)
        print(json.dumps(result))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--extract", default="")
    parser.add_argument("--out", default="")
    parser.add_argument("--grid", type=int, default=32, choices=[32, 64])
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    if not args.extract or not args.out:
        parser.error("--extract and --out are required unless --self-test is used")
    try:
        result = build(args.extract, args.out, args.grid)
    except Exception as error:  # one clear JSON line for the app
        print(json.dumps({"ok": False, "error": str(error)}))
        return 1
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
