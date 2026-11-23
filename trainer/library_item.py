"""Materialise one item from the 3D library.

Every cache row already is a complete library item: a description, a reference image,
four rendered angles and the voxel mesh the renders came from. This tool writes that
item out as normal files so it can be inspected, used as a dataset sample or checked
outside the app:

    mesh.obj        the matching voxel surface, with per-vertex colours
    reference.png   the front reference image
    angle-0..3.png  front, right, back, left
    meta.json       id, description, grid, view list and mesh statistics

    python trainer/library_item.py --cache scenes_cache.npz --index 42 --out library/42
"""
from __future__ import annotations

import argparse
import json
import os
import struct
import sys
import zlib

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import train_anywhere as data  # noqa: E402
from scene_library import (  # noqa: E402
    VIEW_SIZE,
    cache_summary,
    item_identities,
    iter_views,
    render_views,
)
from test_generated import mesh_stats  # noqa: E402


def _write_png(path: str, rgb: np.ndarray) -> None:
    """A minimal RGB PNG encoder, so a library export needs no image package."""
    rgb = np.ascontiguousarray(rgb, dtype=np.uint8)
    height, width, _channels = rgb.shape
    raw = b"".join(b"\x00" + rgb[row].tobytes() for row in range(height))

    def chunk(tag: bytes, payload: bytes) -> bytes:
        return (struct.pack(">I", len(payload)) + tag + payload
                + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF))

    body = b"\x89PNG\r\n\x1a\n"
    body += chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
    body += chunk(b"IDAT", zlib.compress(raw, 6))
    body += chunk(b"IEND", b"")
    with open(path, "wb") as handle:
        handle.write(body)


def _upsampled_colour(colour: np.ndarray, grid: int) -> np.ndarray:
    colour = np.asarray(colour, dtype=np.float32)
    if colour.shape[0] != grid:
        repeat = grid // colour.shape[0]
        colour = np.repeat(np.repeat(np.repeat(colour, repeat, axis=0), repeat, axis=1), repeat, axis=2)
    return np.clip(colour, 0.0, 1.0)


def write_obj(path: str, occupancy, colour) -> None:
    """Write the exposed voxel surface as an OBJ with vertex colours.

    Per-face corners are emitted rather than welded: welding would merge corners of
    differently coloured faces and make the exported mesh disagree with the library item.
    """
    solid = np.asarray(occupancy).astype(bool)
    grid = solid.shape[0]
    rgb = _upsampled_colour(colour, grid)
    padded = np.pad(solid, 1, constant_values=False)
    corners = {
        "+x": ((1, 0, 0), (1, 1, 0), (1, 1, 1), (1, 0, 1)),
        "-x": ((0, 0, 0), (0, 0, 1), (0, 1, 1), (0, 1, 0)),
        "+y": ((0, 1, 0), (1, 1, 0), (1, 1, 1), (0, 1, 1)),
        "-y": ((0, 0, 0), (0, 0, 1), (1, 0, 1), (1, 0, 0)),
        "+z": ((0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1)),
        "-z": ((0, 0, 0), (0, 1, 0), (1, 1, 0), (1, 0, 0)),
    }
    neighbours = {
        "+x": padded[2:, 1:-1, 1:-1], "-x": padded[:-2, 1:-1, 1:-1],
        "+y": padded[1:-1, 2:, 1:-1], "-y": padded[1:-1, :-2, 1:-1],
        "+z": padded[1:-1, 1:-1, 2:], "-z": padded[1:-1, 1:-1, :-2],
    }
    lines: list[str] = []
    index = 1
    for x, y, z in zip(*np.nonzero(solid)):
        red, green, blue = (float(value) for value in rgb[x, y, z])
        for name, neighbour in neighbours.items():
            if neighbour[x, y, z]:
                continue
            face = corners[name]
            for dx, dy, dz in face:
                lines.append(f"v {int(x) + dx} {int(y) + dy} {int(z) + dz} {red:.4f} {green:.4f} {blue:.4f}")
            lines.append(f"f {index} {index + 1} {index + 2} {index + 3}")
            index += 4
    with open(path, "w", encoding="utf8") as handle:
        handle.write("# StudioForge 3D library item\n")
        handle.write("# vertex colour extension: v x y z r g b\n")
        handle.write("\n".join(lines))
        handle.write("\n")


def export_item(cache: str, index: int, out_dir: str) -> dict:
    summary = cache_summary(cache)
    if summary is None:
        raise FileNotFoundError(cache)
    if not 0 <= index < summary["count"]:
        raise IndexError(f"index {index} outside 0..{summary['count'] - 1}")

    tokeniser = data.Tokeniser(data.build_vocab(512), 512)
    store = data.open_scene_store(cache, tokeniser)
    try:
        occupancy, colour, _tokens = store.get(index)
    finally:
        store.close()

    views = None
    try:
        for position, raw in enumerate(iter_views(cache)):
            if position == index:
                views = np.frombuffer(raw, dtype=np.uint8).reshape(4, VIEW_SIZE, VIEW_SIZE, 3)
                break
    except (KeyError, ValueError):
        views = None
    if views is None:
        views = render_views(occupancy, colour)

    os.makedirs(out_dir, exist_ok=True)
    _write_png(os.path.join(out_dir, "reference.png"), views[0])
    for angle in range(views.shape[0]):
        _write_png(os.path.join(out_dir, f"angle-{angle}.png"), views[angle])
    write_obj(os.path.join(out_dir, "mesh.obj"), occupancy, colour)

    stats = mesh_stats(occupancy)
    identity = item_identities(summary)[index]
    meta = {
        "kind": "studioforge-library-item",
        "id": identity,
        "description": summary["texts"][index],
        "grid": list(occupancy.shape),
        "views": [f"angle-{angle}.png" for angle in range(views.shape[0])],
        "reference": "reference.png",
        "mesh": "mesh.obj",
        "meshStats": stats,
    }
    with open(os.path.join(out_dir, "meta.json"), "w", encoding="utf8") as handle:
        json.dump(meta, handle, indent=2)
    return meta


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", required=True)
    parser.add_argument("--index", type=int, required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    meta = export_item(args.cache, args.index, args.out)
    print(json.dumps({"ok": True, "out": os.path.abspath(args.out),
                      "id": meta["id"], "mesh": meta["meshStats"]}), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
