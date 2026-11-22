"""Merge a dropped training-data .npz into the trainer's scene cache.

The trainer's cache layout is packed occupancy bits + float16 colours + captions. A data file
may use that layout or a plain bool/float layout; either is accepted. Captions are the identity
of a scene, so re-importing the same file never duplicates the corpus.

Usage:
  python import_training_data.py --cache scenes_cache.npz path/to/scenes.npz
Prints one JSON line describing the result.
"""
import argparse
import json
import os

import numpy as np


def load_scenes(path):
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
    if len(texts) != len(occ):
        raise ValueError("texts and occupancy rows differ")
    return occ, col, texts


def save_scenes(path, occ, col, texts):
    packed = np.packbits(occ.reshape(len(occ), -1).astype(np.uint8), axis=1)
    np.savez_compressed(
        path,
        occ=packed,
        col=col.astype(np.float16),
        texts=np.array(texts),
        shape=np.array(occ.shape),
        packed=np.array([1]),
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", required=True)
    parser.add_argument("--keep", type=int, default=0, help="keep only the newest N scenes (0 keeps everything)")
    parser.add_argument("incoming")
    args = parser.parse_args()

    occ, col, texts = load_scenes(args.incoming)
    if not len(texts):
        raise ValueError("the file has no scenes")

    known = set()
    if os.path.exists(args.cache):
        old_occ, old_col, old_texts = load_scenes(args.cache)
        if old_occ.shape[1:] != occ.shape[1:]:
            raise ValueError(f"grid mismatch: cache {old_occ.shape[1:]} vs file {occ.shape[1:]}")
        known = set(old_texts)
    else:
        old_occ = old_col = None
        old_texts = []

    keep = [index for index, text in enumerate(texts) if text not in known]
    added = len(keep)
    dropped = 0
    if added:
        new_occ = occ[keep]
        new_col = col[keep]
        if old_occ is not None:
            new_occ = np.concatenate([old_occ, new_occ])
            new_col = np.concatenate([old_col, new_col])
            all_texts = list(old_texts) + [texts[index] for index in keep]
        else:
            all_texts = [texts[index] for index in keep]
        # Automatic refreshes are a rolling window: the newly fetched scenes are already at the
        # end, so keeping the newest N removes the oldest rows instead of growing forever.
        if args.keep > 0 and len(all_texts) > args.keep:
            dropped = len(all_texts) - args.keep
            new_occ = new_occ[-args.keep:]
            new_col = new_col[-args.keep:]
            all_texts = all_texts[-args.keep:]
        os.makedirs(os.path.dirname(os.path.abspath(args.cache)) or ".", exist_ok=True)
        # Replace the cache atomically. Training can be between the previous pass and the next one
        # while an automatic refresh is applying; a reader must see either the old complete file
        # or the new complete file, never a half-written npz.
        temporary = os.path.abspath(args.cache) + ".tmp.npz"
        try:
            save_scenes(temporary, new_occ, new_col, all_texts)
            os.replace(temporary, args.cache)
        finally:
            if os.path.exists(temporary):
                os.remove(temporary)
        total = len(new_occ)
    else:
        total = len(old_texts) if old_occ is not None else 0

    print(json.dumps({
        "ok": True,
        "added": added,
        "dropped": dropped,
        "scenes": total,
        "cache": os.path.abspath(args.cache),
    }))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # the app reads the last JSON line for success or failure
        print(json.dumps({"ok": False, "error": str(error)}))
        raise SystemExit(1)
