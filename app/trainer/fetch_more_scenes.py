"""Fetch additional captioned scenes into a StudioForge scene pack.

The ABO shard used for the first corpus is exhausted at ~7.9k scenes. Cap3D's Objaverse
point clouds live in 47 GB zip shards, which is far too much to download just to add a few
thousand scenes. Hugging Face supports HTTP range requests, so this script reads the zip's
central directory and only fetches the PLY entries it actually needs.

The result is a normal scene pack (occ/col/texts) that the app imports into its cache.

Usage:
  python fetch_more_scenes.py --cache scenes_cache.npz --count 1000 --out more-scenes.npz
Prints progress lines and one final JSON line.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import os
import random
import re
import sys
import time
import urllib.request
import zipfile

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from train_anywhere import read_ascii_ply  # noqa: E402
from import_training_data import save_scenes  # noqa: E402
from scene_library import render_views  # noqa: E402
from scene_quality import assess, caption_problem  # noqa: E402

SHARD_URL = "https://huggingface.co/datasets/tiange/Cap3D/resolve/main/PointCloud_zips/compressed_pcs_{shard:02d}.zip"
# The full table covers 785k Objaverse objects; `misc/Cap3D_automated_Objaverse.csv` is the
# older, smaller release. Using a versioned local name matters: the download is skipped when a
# file of that name already exists, so a new table under the old name would never reach a PC
# that had already fetched the previous one.
CAPTIONS_URL = "https://huggingface.co/datasets/tiange/Cap3D/resolve/main/Cap3D_automated_Objaverse_full.csv"
CAPTIONS_FILE = "Cap3D_automated_Objaverse_full.csv"
PREFIXES = ("A 3D model of ", "3D model of ", "An image of ")
SHARD_COUNT = 47


class EmptyShard(RuntimeError):
    """This shard has no captioned object that is not already in the library."""


class HTTPRangeFile(io.RawIOBase):
    """A seekable read-only file backed by HTTP range requests.

    zipfile only needs seek/read, so this lets it read a remote shard's index and individual
    members without downloading the whole archive.
    """

    def __init__(self, url: str, timeout: int = 90):
        self.url = url
        self.timeout = timeout
        self.pos = 0
        request = urllib.request.Request(url, method="HEAD")
        with urllib.request.urlopen(request, timeout=timeout) as response:
            length = response.headers.get("Content-Length")
        if not length:
            raise RuntimeError("the scene server did not report a file size")
        self.size = int(length)
        if self.size < 1_000_000:
            raise RuntimeError(f"the scene shard is unexpectedly small ({self.size} bytes)")

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.pos

    def seek(self, offset: int, whence: int = 0) -> int:
        if whence == 0:
            self.pos = offset
        elif whence == 1:
            self.pos += offset
        elif whence == 2:
            self.pos = self.size + offset
        else:
            raise ValueError(f"invalid whence {whence}")
        return self.pos

    def _read(self, length: int) -> bytes:
        if self.pos >= self.size or length <= 0:
            return b""
        end = min(self.size, self.pos + length) - 1
        last: Exception | None = None
        for attempt in range(3):
            try:
                request = urllib.request.Request(
                    self.url, headers={"Range": f"bytes={self.pos}-{end}"}
                )
                with urllib.request.urlopen(request, timeout=self.timeout) as response:
                    if getattr(response, "status", 206) != 206:
                        raise RuntimeError("the scene server ignored the range request")
                    data = response.read()
                if not data:
                    raise RuntimeError("empty range response")
                self.pos += len(data)
                return data
            except Exception as error:  # network hiccups are normal on large downloads
                last = error
                if attempt < 2:
                    time.sleep(1 + attempt * 2)
        raise RuntimeError(f"could not read remote zip range: {last}")

    def readinto(self, buffer) -> int:
        data = self._read(len(buffer))
        buffer[: len(data)] = data
        return len(data)


def short_caption(text: str) -> str:
    """One clean caption line: first sentence, boilerplate removed, 120 characters."""
    short = str(text).strip().split(". ")[0].rstrip(". ")[:160]
    # Generated captions are not consistently capitalised, and stripping once can expose a
    # second prefix ("A 3D model of An image of ..."), so repeat until nothing changes.
    changed = True
    while changed:
        changed = False
        lowered = short.lower()
        for prefix in PREFIXES:
            if lowered.startswith(prefix.lower()):
                short = short[len(prefix):].strip()
                changed = True
                break
    # "3D model of" alone names no object; treat the leftover connector as no caption.
    if short.lower().strip(" .") in {"", "of", "a", "an", "the"}:
        return ""
    if re.fullmatch(r"(?:an?\s+)?(?:3d\s+model|image)(?:\s+of)?", short.strip(" ."), re.IGNORECASE):
        return ""
    return short[:120]


def download_captions(data_dir: str) -> dict[str, str]:
    """Download the Objaverse caption table once and return uid -> short caption."""
    os.makedirs(data_dir, exist_ok=True)
    target = os.path.join(data_dir, CAPTIONS_FILE)
    if not (os.path.exists(target) and os.path.getsize(target) > 1_000_000):
        part = target + ".part"
        print("captions: downloading the Cap3D Objaverse table (about 200 MB)", flush=True)
        with urllib.request.urlopen(CAPTIONS_URL, timeout=180) as response, open(part, "wb") as handle:
            while True:
                chunk = response.read(8 * 1024 * 1024)
                if not chunk:
                    break
                handle.write(chunk)
        os.replace(part, target)
    captions: dict[str, str] = {}
    with open(target, newline="", encoding="utf-8", errors="ignore") as handle:
        for row in csv.reader(handle):
            if len(row) < 2:
                continue
            uid = row[0].strip()
            # Objaverse-XL rows use 64-character SHA256 hashes. Their point clouds are not in
            # the Objaverse shards this fetch reads, so keeping them would only waste memory.
            if not uid or len(uid) > 32:
                continue
            short = short_caption(row[1])
            if not short:
                continue
            captions[uid] = short
    print(f"captions: {len(captions):,} usable", flush=True)
    return captions


def voxelise(points, grid: int, colour_grid: int):
    """The trainer's voxeliser without SciPy, which the portable runtime does not ship.

    A 3x3x3 closing and a six-connected exterior flood are tiny at 32³ and produce the same
    occupancy as scipy.ndimage's binary closing + fill holes for these dense point clouds.
    """
    lo = points[:, :3].min(axis=0)
    span = float((points[:, :3].max(axis=0) - lo).max()) or 1.0
    inner = grid - 4
    cells = np.clip(2 + ((points[:, :3] - lo) / span * inner).astype(np.int32), 2, grid - 3)
    occupancy = np.zeros((grid, grid, grid), dtype=bool)
    colour_sum = np.zeros((grid, grid, grid, 3), dtype=np.float32)
    counts = np.zeros((grid, grid, grid), dtype=np.float32)
    np.add.at(occupancy, (cells[:, 0], cells[:, 1], cells[:, 2]), True)
    np.add.at(colour_sum, (cells[:, 0], cells[:, 1], cells[:, 2]), points[:, 3:6].astype(np.float32))
    np.add.at(counts, (cells[:, 0], cells[:, 1], cells[:, 2]), 1)

    padded = np.pad(occupancy, 1)
    dilated = np.zeros_like(occupancy)
    for dx in range(3):
        for dy in range(3):
            for dz in range(3):
                dilated |= padded[dx:dx + grid, dy:dy + grid, dz:dz + grid]
    padded = np.pad(dilated, 1)
    closed = np.ones_like(dilated)
    for dx in range(3):
        for dy in range(3):
            for dz in range(3):
                closed &= padded[dx:dx + grid, dy:dy + grid, dz:dz + grid]

    empty = ~closed
    outside = np.zeros_like(closed)
    outside[0, :, :] = empty[0, :, :]
    outside[-1, :, :] = empty[-1, :, :]
    outside[:, 0, :] |= empty[:, 0, :]
    outside[:, -1, :] |= empty[:, -1, :]
    outside[:, :, 0] |= empty[:, :, 0]
    outside[:, :, -1] |= empty[:, :, -1]
    for _ in range(3 * grid):
        previous = outside.copy()
        outside[1:, :, :] |= previous[:-1, :, :]
        outside[:-1, :, :] |= previous[1:, :, :]
        outside[:, 1:, :] |= previous[:, :-1, :]
        outside[:, :-1, :] |= previous[:, 1:, :]
        outside[:, :, 1:] |= previous[:, :, :-1]
        outside[:, :, :-1] |= previous[:, :, 1:]
        outside &= empty
        if np.array_equal(outside, previous):
            break
    solid = closed | (empty & ~outside)
    if solid.sum() < 200 or solid.sum() > grid ** 3 * 0.8:
        return None

    safe = np.maximum(counts, 1)
    colours = colour_sum / safe[..., None]
    # Keep this in step with train_anywhere.voxelise: 0..1 float colours and colourless files
    # must not become black scenes.
    peak = float(colours.max()) if colours.size else 0.0
    if peak <= 0.0:
        colours[...] = 160.0
    elif peak <= 1.5:
        colours *= 255.0
    mean = colours[counts > 0].mean(axis=0) if (counts > 0).any() else np.array([160, 160, 160], dtype=np.float32)
    colours[counts == 0] = mean
    step = grid // colour_grid
    coarse = colours.reshape(colour_grid, step, colour_grid, step, colour_grid, step, 3).mean(axis=(1, 3, 5))
    return solid, (coarse / 255.0).astype(np.float32)


def known_items(cache: str) -> tuple[set[str], set[str]]:
    """Object ids and captions already in the library.

    A missing cache is normal on a profile that has never imported anything; the fetch then
    has nothing to exclude and the importer creates the cache from the pack.
    """
    if not os.path.exists(cache):
        print(f"cache: {cache} does not exist yet; nothing to exclude", flush=True)
        return set(), set()
    with np.load(cache, allow_pickle=False) as saved:
        if "texts" not in saved.files:
            raise RuntimeError("scene cache has no captions")
        texts = {str(text) for text in saved["texts"]}
        ids = {str(value) for value in saved["ids"]} if "ids" in saved.files else set()
    return ids, texts


def fetch_pack(cache: str, data_dir: str, out: str, count: int, shard: int, seed: int) -> int:
    captions = download_captions(data_dir)
    known_ids, known_texts = known_items(cache)
    # Once the library carries object ids, a caption is no longer an identity: many
    # different chairs can share the caption "a chair" and all of them are kept. A cache
    # from before ids existed still falls back to caption filtering, so it never grows by
    # re-adding the same scenes.
    use_ids = bool(known_ids)
    print(f"cache: {len(known_ids):,} ids / {len(known_texts):,} captions already known", flush=True)

    remote = HTTPRangeFile(SHARD_URL.format(shard=shard))
    print(f"shard {shard}: {remote.size / 1e9:.1f} GB, reading its index", flush=True)
    archive = zipfile.ZipFile(remote)
    names = [name for name in archive.namelist() if name.lower().endswith(".ply")]
    print(f"shard {shard}: {len(names):,} point clouds available", flush=True)

    candidates: list[tuple[str, str, str]] = []
    selected: set[str] = set()
    for name in names:
        uid = os.path.basename(name)[:-4]
        text = captions.get(uid)
        # Do not spend a download on a caption the importer would refuse anyway.
        if not text or caption_problem(text):
            continue
        identity = uid if use_ids else text
        if identity in selected:
            continue
        if use_ids and uid in known_ids:
            continue
        if not use_ids and text in known_texts:
            continue
        selected.add(identity)
        candidates.append((name, text, uid))
    if not candidates:
        raise EmptyShard("no new captioned scenes remain in this shard")
    random.Random(seed).shuffle(candidates)
    print(f"new captioned objects available: {len(candidates):,}; fetching {count:,}", flush=True)

    occupancies, colours, texts, ids, views = [], [], [], [], []
    attempts = 0
    started = time.time()
    while len(texts) < count and attempts < min(len(candidates), count * 8):
        name, text, uid = candidates[attempts]
        attempts += 1
        try:
            raw = archive.read(name)
        except Exception as error:
            print(f"  skip {os.path.basename(name)}: {error}", flush=True)
            continue
        points = read_ascii_ply(raw)
        if points is None or len(points) < 50:
            continue
        result = voxelise(points, 32, 16)
        if result is None:
            continue
        # The same gate the importer uses, run before the scene is packed: a solid block or a
        # cloud of debris would otherwise cost its place in the pack and be dropped on import.
        if not assess(result[0], result[1], text)["ok"]:
            continue
        occupancies.append(result[0])
        colours.append(result[1])
        texts.append(text)
        ids.append(uid)
        views.append(render_views(result[0], result[1]))
        if len(texts) % 10 == 0 or len(texts) == count:
            elapsed = max(0.001, time.time() - started)
            print(f"progress {len(texts)}/{count} · {len(texts) / elapsed:.2f} scenes/s", flush=True)

    if not texts:
        raise RuntimeError("none of the fetched point clouds produced a usable scene")
    occ = np.stack(occupancies)
    col = np.stack(colours)
    os.makedirs(os.path.dirname(os.path.abspath(out)) or ".", exist_ok=True)
    save_scenes(out, occ, col, texts, ids, np.stack(views))
    print(f"wrote {len(texts):,} scenes with a reference image and {views[0].shape[0]} angles to {out}", flush=True)
    return len(texts)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", required=True)
    parser.add_argument("--count", type=int, default=1000)
    parser.add_argument("--shard", type=int, default=0)
    parser.add_argument("--scan", type=int, default=1, help="try up to N consecutive shards when one is exhausted")
    parser.add_argument("--seed", type=int, default=17)
    parser.add_argument(
        "--data",
        default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "data"),
    )
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    try:
        scenes = 0
        used = -1
        for offset in range(min(max(1, args.scan), SHARD_COUNT)):
            shard = (args.shard + offset) % SHARD_COUNT
            try:
                scenes = fetch_pack(args.cache, args.data, args.out, max(1, args.count), shard, args.seed + offset)
                used = shard
                break
            except EmptyShard as empty:
                print(f"shard {shard}: {empty}; trying the next one", flush=True)
        if used < 0 or scenes < 1:
            raise RuntimeError("no new captioned scenes remain in the scanned shards")
        print(json.dumps({"ok": True, "scenes": scenes, "shard": used, "path": os.path.abspath(args.out)}), flush=True)
        return 0
    except Exception as error:
        print(json.dumps({"ok": False, "error": str(error)}), flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
