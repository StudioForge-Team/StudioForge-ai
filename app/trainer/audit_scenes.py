"""Review export for the training corpus.

`import_training_data.py` rejects only scenes that are clearly broken. This tool shows what
the gate and the quality score think of the rows already in the cache, so a human can look
at the worst ones before trusting any stricter filter:

    python trainer/audit_scenes.py --cache scenes_cache.npz --out audit --worst 10

It writes `audit.json` (every row's score, reasons and stats, plus a summary) and exports
the worst `--worst` items with `library_item.py`, so each one arrives as a reference image,
four angles, an OBJ and its caption. Nothing in the corpus is modified.

Use this before adding a semantic caption check: export the worst rows, look at the images,
and only then decide whether a score should weight or quarantine them.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from scene_library import (  # noqa: E402
    ANGLES,
    VIEW_SIZE,
    cache_summary,
    iter_colours,
    iter_occupancy,
    iter_views,
)
from scene_quality import assess  # noqa: E402


def _occupancy(raw: bytes, grid: int) -> np.ndarray:
    volume = grid ** 3
    bits = np.unpackbits(np.frombuffer(raw, dtype=np.uint8))[:volume]
    return bits.reshape(grid, grid, grid).astype(bool)


def _colour(raw: bytes, side: int) -> np.ndarray:
    values = np.frombuffer(raw, dtype=np.float16)
    return values.reshape(side, side, side, 3)


def audit(cache: str, limit: int = 0) -> list[dict]:
    summary = cache_summary(cache)
    if summary is None:
        raise FileNotFoundError(cache)
    grid = int(summary["grid_shape"][0])
    side = int(summary["colour_shape"][0])
    texts = summary["texts"]
    total = summary["count"] if limit <= 0 else min(limit, summary["count"])

    # A generator raises only when read, so decide from the cache metadata instead of letting
    # a view-less corpus fail in the middle of the scan.
    views = iter_views(cache, take=total) if summary.get("has_views") else None

    rows: list[dict] = []
    occupancies = iter_occupancy(cache, take=total)
    colours = iter_colours(cache, take=total)
    for index, (occ_raw, col_raw) in enumerate(zip(occupancies, colours)):
        frame = next(views) if views is not None else None
        report = assess(
            _occupancy(occ_raw, grid),
            _colour(col_raw, side),
            texts[index] if index < len(texts) else "",
            np.frombuffer(frame, dtype=np.uint8).reshape(ANGLES, VIEW_SIZE, VIEW_SIZE, 3)
            if frame is not None else None,
        )
        rows.append({
            "index": index,
            "caption": texts[index] if index < len(texts) else "",
            **report,
        })
    return rows


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", required=True)
    parser.add_argument("--out", default="audit", help="folder for audit.json and the worst items")
    parser.add_argument("--worst", type=int, default=8, help="how many items to export for review")
    parser.add_argument("--limit", type=int, default=0, help="only scan the first N rows (0 scans all)")
    args = parser.parse_args()

    try:
        rows = audit(args.cache, args.limit)
        os.makedirs(args.out, exist_ok=True)
        failed = [row for row in rows if not row["ok"]]
        ranked = sorted(rows, key=lambda row: (row["ok"], row["score"]))
        worst = ranked[: max(0, args.worst)]

        exported: list[str] = []
        if worst:
            from library_item import export_item  # imported late: it pulls in the data stack
            for row in worst:
                target = os.path.join(args.out, f"worst-{row['index']:06d}")
                try:
                    export_item(args.cache, row["index"], target)
                    exported.append(target)
                except Exception as error:  # one bad row must not stop the review export
                    row["exportError"] = str(error)

        summary = {
            "ok": True,
            "cache": os.path.abspath(args.cache),
            "out": os.path.abspath(args.out),
            "scanned": len(rows),
            "failed": len(failed),
            "reasons": {
                reason: sum(1 for row in failed if reason in row["reasons"])
                for reason in sorted({reason for row in failed for reason in row["reasons"]})
            },
            "worst": [
                {"index": row["index"], "score": row["score"], "reasons": row["reasons"],
                 "caption": row["caption"][:120]}
                for row in worst
            ],
            "exported": exported,
        }
        with open(os.path.join(args.out, "audit.json"), "w", encoding="utf8") as handle:
            json.dump({"summary": summary, "rows": rows}, handle, indent=2)
        print(json.dumps(summary), flush=True)
        return 0
    except Exception as error:  # the app reads the last JSON line for success or failure
        print(json.dumps({"ok": False, "error": str(error)}), flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
