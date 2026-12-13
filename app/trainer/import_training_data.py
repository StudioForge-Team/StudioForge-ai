"""Merge a scene pack into the trainer's library.

The library is append-only. A caption is no longer a scene's identity: the source
object id is, so two different chairs with the same short caption both stay. That
is what keeps the library growing instead of stopping at the number of unique
captions. Packs without ids, and caches written before ids existed, fall back to
the caption for identity.

Merging streams the old rows into the new npz. It never unpacks the whole corpus,
so an unlimited library costs disk and merge time, not RAM. Old caches without
views get their four reference angles rendered during the merge, so every item in
the library ends up with a reference image, several angles and its matching voxel
mesh (occupancy + colours).

Usage:
  python import_training_data.py --cache scenes_cache.npz path/to/scenes.npz
Prints one JSON line describing the result.
"""
import argparse
import json
import os

import numpy as np

from scene_library import (
    ANGLES,
    VIEW_SIZE,
    CacheWriter,
    cache_summary,
    item_identities,
    iter_colours,
    iter_occupancy,
    iter_views,
    render_views,
)
from scene_quality import assess


def load_scenes(path):
    """Read a pack (packed or legacy layout) into arrays, ids and rendered views."""
    saved = np.load(path, allow_pickle=False)
    if "occ" not in saved.files or "col" not in saved.files or "texts" not in saved.files:
        raise ValueError("missing occ/col/texts arrays")
    occ, col = saved["occ"], saved["col"]
    if "packed" in saved.files:
        shape = tuple(int(v) for v in saved["shape"])
        volume = int(np.prod(shape[1:]))
        occ = np.unpackbits(np.asarray(occ).astype(np.uint8), axis=1)[:, :volume].reshape(shape).astype(bool)
        col = col.astype(np.float32)
    else:
        occ = occ.astype(bool)
        col = col.astype(np.float32)
    texts = [str(text) for text in saved["texts"]]
    ids = [str(value) for value in saved["ids"]] if "ids" in saved.files else []
    views = np.asarray(saved["views"]) if "views" in saved.files else None
    if len(texts) != len(occ):
        raise ValueError("texts and occupancy rows differ")
    if ids and len(ids) != len(occ):
        raise ValueError("ids and occupancy rows differ")
    if views is not None and (
        views.shape != (len(occ), ANGLES, VIEW_SIZE, VIEW_SIZE, 3) or views.dtype != np.uint8
    ):
        views = None
    if views is None:
        views = np.stack([render_views(occ[index], col[index]) for index in range(len(occ))])
    return occ, col, texts, ids, views


def save_scenes(path, occ, col, texts, ids=None, views=None):
    """Write a normal scene pack, including ids and rendered views when available."""
    occ = np.asarray(occ)
    col = np.asarray(col)
    packed = np.packbits(occ.reshape(len(occ), -1).astype(np.uint8), axis=1)
    if views is None:
        views = np.stack([render_views(occ[index], col[index]) for index in range(len(occ))])
    np.savez_compressed(
        path,
        occ=packed,
        col=col.astype(np.float16),
        texts=np.array(texts),
        ids=np.array(ids if ids else ["text:" + text for text in texts]),
        views=np.asarray(views, dtype=np.uint8),
        shape=np.array(occ.shape),
        packed=np.array([1]),
    )


def merge(cache, incoming, keep=0):
    new_occ, new_col, new_texts, new_ids, new_views = load_scenes(incoming)
    if not len(new_texts):
        raise ValueError("the file has no scenes")

    if os.path.exists(cache):
        summary = cache_summary(cache)
        if summary["grid_shape"] != tuple(new_occ.shape[1:]):
            raise ValueError(f"grid mismatch: cache {summary['grid_shape']} vs file {tuple(new_occ.shape[1:])}")
        old_count = summary["count"]
        old_texts = summary["texts"]
        old_ids = summary["ids"]
        old_identities = item_identities(summary)
        has_views = summary["has_views"]
        packed = summary["packed"]
    else:
        summary = None
        old_count = 0
        old_texts, old_ids, old_identities = [], [], []
        has_views, packed = False, True

    known = set(old_identities)
    added: list[int] = []
    rejected: list[dict] = []
    new_identities: list[str] = []
    for index, text in enumerate(new_texts):
        identity = new_ids[index] if index < len(new_ids) and new_ids[index] else "text:" + text
        new_identities.append(identity)
        if identity in known:
            continue
        # Check before marking the id as known: a rejected scene is not in the library, so a
        # corrected copy in a later pack must still be importable.
        report = assess(
            new_occ[index],
            new_col[index],
            text,
            new_views[index] if new_views is not None else None,
        )
        if not report["ok"]:
            rejected.append({"id": identity, "reasons": report["reasons"], "score": report["score"]})
            continue
        known.add(identity)
        added.append(index)

    total = old_count + len(added)
    start = max(0, total - keep) if keep > 0 else 0
    kept_old = min(old_count, max(0, old_count - start))
    kept_new = added[max(0, start - old_count):]
    final_count = kept_old + len(kept_new)
    if final_count == 0:
        # Tell the user what was wrong instead of the old, unhelpful "no scenes" message: a pack
        # that is entirely broken and a pack that was trimmed to nothing are different problems.
        detail = "; ".join(rejected[0]["reasons"]) if rejected else "the pack has no usable scenes"
        raise ValueError(
            f"every scene in the pack failed the quality check ({len(rejected)} rejected): {detail}"
        )
    dropped = total - final_count
    grid = new_occ.shape[1]
    new_colour_shape = tuple(int(v) for v in new_col.shape[1:])
    # The spatial U-Net's colour head is 16³ at a 32³ grid (half the occupancy side).
    # A Forge pack is authored at 32³ colour, so matching the old cache's colour grid,
    # or the model's half-grid for a brand-new cache, keeps training compatible.
    colour_shape = (
        tuple(int(v) for v in summary["colour_shape"])
        if summary
        else (grid // 2, grid // 2, grid // 2, 3)
    )
    old_colour_shape = tuple(int(v) for v in summary["colour_shape"]) if summary else colour_shape
    packed_bytes = int(np.ceil(grid ** 3 / 8))
    if not kept_new and not dropped:
        return {"added": 0, "dropped": 0, "scenes": old_count,
                "rejected": len(rejected), "rejections": rejected[:5]}

    kept_texts = old_texts[start:old_count] + [new_texts[index] for index in kept_new]
    kept_ids = (
        [(old_ids[index] if index < len(old_ids) and old_ids[index] else "text:" + old_texts[index])
         for index in range(start, old_count)]
        + [new_identities[index] for index in kept_new]
    )

    temporary = os.path.abspath(cache) + ".tmp.npz"
    try:
        with CacheWriter(temporary) as writer:
            writer.rows(
                "occ",
                (final_count, packed_bytes),
                "|u1",
                _occupancy_rows(cache, start, kept_old, packed, new_occ, kept_new),
            )
            writer.rows(
                "col",
                (final_count, *colour_shape),
                "<f2",
                _colour_rows(cache, start, kept_old, new_col, kept_new, old_colour_shape, new_colour_shape, colour_shape),
            )
            writer.rows(
                "views",
                (final_count, ANGLES, VIEW_SIZE, VIEW_SIZE, 3),
                "|u1",
                _view_rows(cache, summary, start, kept_old, has_views, packed, new_views, kept_new, grid),
            )
            writer.array("texts", np.array(kept_texts))
            writer.array("ids", np.array(kept_ids))
            writer.array("shape", np.array([final_count, grid, grid, grid]))
            writer.array("packed", np.array([1]))
        os.replace(temporary, cache)
    finally:
        if os.path.exists(temporary):
            os.remove(temporary)

    return {"added": len(kept_new), "dropped": dropped, "scenes": final_count,
            "rejected": len(rejected), "rejections": rejected[:5]}


def _occupancy_rows(cache, start, kept_old, packed, new_occ, kept_new):
    if kept_old:
        yield from iter_occupancy(cache, skip=start, take=kept_old, packed=packed)
    for index in kept_new:
        yield np.packbits(new_occ[index].reshape(-1).astype(np.uint8)).tobytes()


def _resize_colour_row(data, source_shape, target_shape):
    """Match an old cache's colour grid (often 16³) to the incoming pack's grid (32³).

    A byte-for-byte copy with a new header used to corrupt every colour row after the
    merge: the header said 32³ while the old rows were still 16³. Repeat integer
    factors and fall back to nearest-neighbour for any other shape.
    """
    if tuple(source_shape) == tuple(target_shape):
        return data
    colour = np.frombuffer(data, dtype=np.float16).reshape(tuple(int(v) for v in source_shape))
    for axis, (source, target) in enumerate(zip(colour.shape, tuple(int(v) for v in target_shape))):
        if source == target:
            continue
        if source > 0 and target % source == 0:
            colour = np.repeat(colour, target // source, axis=axis)
        else:
            indexes = (np.arange(target) * source // max(1, target)).clip(0, source - 1)
            colour = np.take(colour, indexes, axis=axis)
    return np.ascontiguousarray(colour, dtype=np.float16).tobytes()


def _colour_rows(cache, start, kept_old, new_col, kept_new, old_shape, new_shape, target_shape):
    if kept_old:
        for row in iter_colours(cache, skip=start, take=kept_old):
            yield _resize_colour_row(row, old_shape, target_shape)
    for index in kept_new:
        row = np.ascontiguousarray(new_col[index], dtype=np.float16).tobytes()
        yield _resize_colour_row(row, new_shape, target_shape)


def _render_legacy_rows(cache, start, kept_old, packed, grid):
    """Render old rows that predate stored views, reading occupancy+colour in lockstep."""
    occupancy_rows = iter_occupancy(cache, skip=start, take=kept_old, packed=packed)
    colour_rows = iter_colours(cache, skip=start, take=kept_old)
    volume = grid ** 3
    for occ_bytes, col_bytes in zip(occupancy_rows, colour_rows):
        occ = np.unpackbits(np.frombuffer(occ_bytes, dtype=np.uint8))[:volume].reshape(grid, grid, grid).astype(bool)
        colour = np.frombuffer(col_bytes, dtype=np.float16)
        side = int(round((colour.size / 3) ** (1 / 3)))
        colour = colour.reshape(side, side, side, 3)
        yield render_views(occ, colour).tobytes()


def _view_rows(cache, summary, start, kept_old, has_views, packed, new_views, kept_new, grid):
    if kept_old and has_views:
        yield from iter_views(cache, skip=start, take=kept_old)
    elif kept_old:
        yield from _render_legacy_rows(cache, start, kept_old, packed, grid)
    for index in kept_new:
        yield np.asarray(new_views[index], dtype=np.uint8).tobytes()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", required=True)
    parser.add_argument("--keep", type=int, default=0, help="keep only the newest N scenes (0 keeps everything)")
    parser.add_argument("incoming")
    args = parser.parse_args()
    try:
        result = merge(args.cache, args.incoming, args.keep)
        print(json.dumps({"ok": True, "cache": os.path.abspath(args.cache), **result}), flush=True)
        return 0
    except Exception as error:  # the app reads the last JSON line for success or failure
        print(json.dumps({"ok": False, "error": str(error)}), flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
