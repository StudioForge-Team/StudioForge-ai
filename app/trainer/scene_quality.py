"""Deterministic quality checks for training scenes.

The corpus is assembled from ABO and Cap3D/Objaverse, whose captions are generated
automatically and whose point clouds are voxelised before they arrive. That leaves two
kinds of fault the trainer should never learn from:

  * a scene that is not a usable object at all: empty, a solid block, or a cloud of
    disconnected debris;
  * a row whose caption is missing, an object id, or a placeholder such as "3D model".

These checks are arithmetic, not a model. They are deliberately conservative: a scene is
only rejected when it is clearly broken, because a filter that guesses at meaning throws
away exactly the unusual shapes the model needs. Semantic caption agreement is a separate,
softer signal (see audit_scenes.py for the review export); it must not delete data here.
"""
from __future__ import annotations

import math
import re

import numpy as np

# A 32^3 scene holds 32,768 voxels. 0.1% is about 33 voxels: below that there is nothing
# left of an object. A sword blade is around 1%, so the floor is well under real geometry.
MIN_FILL = 0.001
# Above this the row is a filled cube, not an object with a silhouette.
MAX_FILL = 0.85
# Debris: many separate bodies where the largest is only a small share of the volume.
MAX_COMPONENTS = 8
MIN_COMPONENT_SHARE = 0.35
MAX_CAPTION = 400

_PLACEHOLDER_CAPTION = re.compile(
    r"^(?:a\s+)?(?:3d\s+model|model|object|mesh|untitled|unknown|none|null|n/?a|test|sample)"
    r"(?:\s+(?:of|a|an|the))?[\s.!]*$",
    re.IGNORECASE,
)
_OBJECT_ID = re.compile(r"^[0-9a-f]{8,}$", re.IGNORECASE)


def caption_problem(caption) -> str:
    """Why a caption cannot label a training scene, or "" when it can."""
    text = str(caption or "").strip()
    if len(text) < 3:
        return "caption missing"
    if _OBJECT_ID.match(text):
        return "caption is an object id"
    if _PLACEHOLDER_CAPTION.match(text):
        return "caption is a placeholder"
    if not re.search(r"[a-z]", text, re.IGNORECASE):
        return "caption has no words"
    if len(text) > MAX_CAPTION:
        return "caption too long"
    return ""


def component_stats(solid: np.ndarray) -> tuple[int, int]:
    """(bodies, largest body size) by 6-connected flood fill.

    The corpus grid is small enough that a deque walk is cheaper than pulling in scipy,
    and this runs once per imported row rather than during training.
    """
    grid = solid.shape[0]
    visited = np.zeros_like(solid, dtype=bool)
    bodies = 0
    largest = 0
    for sx, sy, sz in zip(*np.nonzero(solid)):
        if visited[sx, sy, sz]:
            continue
        bodies += 1
        size = 0
        stack = [(int(sx), int(sy), int(sz))]
        visited[sx, sy, sz] = True
        while stack:
            x, y, z = stack.pop()
            size += 1
            for nx, ny, nz in (
                (x + 1, y, z), (x - 1, y, z),
                (x, y + 1, z), (x, y - 1, z),
                (x, y, z + 1), (x, y, z - 1),
            ):
                if 0 <= nx < grid and 0 <= ny < grid and 0 <= nz < grid:
                    if solid[nx, ny, nz] and not visited[nx, ny, nz]:
                        visited[nx, ny, nz] = True
                        stack.append((nx, ny, nz))
        largest = max(largest, size)
    return bodies, largest


def _fill_score(fill: float) -> float:
    """1 near a normal object's fill, falling away toward empty and toward a solid cube."""
    if fill <= 0:
        return 0.0
    distance = abs(math.log10(fill) - math.log10(0.08))
    return max(0.0, 1.0 - distance / 3.0)


def assess(occupancy, colour=None, caption=None, views=None) -> dict:
    """Measure one scene. `ok` is the import gate; `score` ranks it for review."""
    solid = np.asarray(occupancy).astype(bool)
    reasons: list[str] = []
    warnings: list[str] = []
    stats = {"voxels": 0, "fill": 0.0, "components": 0, "largestShare": 0.0, "bbox": [0, 0, 0]}

    if solid.ndim != 3 or len(set(solid.shape)) != 1:
        return {"ok": False, "score": 0.0, "reasons": ["occupancy is not a cube"],
                "warnings": [], "stats": stats}
    grid = solid.shape[0]
    voxels = int(solid.sum())
    fill = voxels / float(grid ** 3)
    stats["voxels"] = voxels
    stats["fill"] = round(fill, 5)

    if voxels == 0:
        return {"ok": False, "score": 0.0, "reasons": ["empty volume"],
                "warnings": [], "stats": stats}

    coords = np.nonzero(solid)
    stats["bbox"] = [int(coords[axis].max() - coords[axis].min() + 1) for axis in range(3)]
    bodies, largest = component_stats(solid)
    share = largest / float(voxels)
    stats["components"] = bodies
    stats["largestShare"] = round(share, 4)

    if fill < MIN_FILL:
        reasons.append("too sparse to be an object")
    if fill > MAX_FILL:
        reasons.append("solid block, no silhouette")
    if bodies >= MAX_COMPONENTS and share < MIN_COMPONENT_SHARE:
        reasons.append(f"disconnected debris ({bodies} bodies, largest {share:.0%})")
    if any(extent < 2 for extent in stats["bbox"]):
        reasons.append("flat/empty dimension")

    text_problem = caption_problem(caption)
    if text_problem:
        reasons.append(text_problem)

    if colour is not None:
        values = np.asarray(colour, dtype=np.float32)
        if values.size and not np.isfinite(values).all():
            reasons.append("non-finite colour")
        elif values.size and float(values.max()) <= 0.0:
            warnings.append("uncoloured")
        elif values.size and (float(values.min()) < 0.0 or float(values.max()) > 1.0):
            warnings.append("colour outside 0..1")

    if views is not None:
        frames = np.asarray(views)
        if frames.ndim != 4 or frames.shape[-1] != 3:
            reasons.append("view layout is wrong")
        elif int(frames.max()) == 0:
            # Exactly zero everywhere means the renders were never written. Dark is not broken:
            # a black car can sit below the old threshold, so that is only a warning.
            reasons.append("views are empty")
        elif int(frames.max()) <= 8:
            warnings.append("views are very dark")

    # Cropping at the grid edge is legal but hides part of the object; warn so the audit
    # export shows it without discarding the scene.
    if any(coords[axis].min() == 0 and coords[axis].max() == grid - 1 for axis in range(3)):
        warnings.append("fills the grid on an axis")

    score = 0.45 * share + 0.35 * _fill_score(fill) + (0.0 if text_problem else 0.2)
    if reasons:
        score *= 0.25
    return {
        "ok": not reasons,
        "score": round(float(max(0.0, min(1.0, score))), 4),
        "reasons": reasons,
        "warnings": warnings,
        "stats": stats,
    }
