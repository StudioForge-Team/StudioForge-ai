"""StudioForge text-and-image-to-3D trainer. It runs entirely on this PC (CPU or a local CUDA card):
short contribution passes, or a longer manual run. Every scene also yields a front silhouette, so
the image branch learns to turn a reference outline into occupancy.

    python train_anywhere.py --steps 800 --init-from installed.json
    python train_anywhere.py --steps 4000 --shards 0,1,2 --grid 32 --hidden 256
    python train_anywhere.py --self-test          # no download, 60 steps, verifies the pipeline

Output: own-model.json (the app installs newer exports from Downloads, imports or its trainer folder automatically).

Data: Cap3D/ABO point clouds from Hugging Face (CC-BY-4.0). Downloads are resumable and the
voxelised corpus is cached to scenes_cache.npz, so every later run skips both steps.
"""

from __future__ import annotations

import argparse
import atexit
import base64
import csv
import io
import json
import math
import os
import re
import sqlite3
import sys
import time
import zlib
from datetime import datetime, timezone
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import torch
from scene_library import cache_summary, iter_colours, iter_occupancy, render_views
import torch.distributed as dist
import torch.nn as nn
import torch.nn.functional as F
from torch.nn.parallel import DistributedDataParallel as DDP
from torch.utils.data import DataLoader, Dataset

BASE_URL = "https://huggingface.co/datasets/tiange/Cap3D/resolve/main/PointCloud_zips_ABO/compressed_pcs_{:02d}.zip"
CAPTIONS_URL = "https://huggingface.co/datasets/tiange/Cap3D/resolve/main/Cap3D_automated_ABO.csv"

SHAPES = ["cube", "sphere", "cylinder", "cone", "torus", "wedge", "plank", "ring", "arch", "pillar", "block", "dome"]
MATERIALS = ["wooden", "metal", "stone", "plastic", "glass", "neon", "rusted", "polished", "crystal", "brick"]
EXTRA = ["small", "large", "tall", "wide", "thin", "round", "square", "smooth", "layered", "stacked", "old", "shiny", "dark", "light"]
OBJECTS = ["crate", "barrel", "tree", "rock", "table", "chair", "lamp", "tower", "statue", "robot", "car", "boat",
           "sword", "shield", "house", "bridge", "fence", "wall", "door", "stair", "ladder", "sign", "chest",
           "potion", "gem", "coin", "key", "book", "cake", "burger", "flower", "mushroom", "cactus", "pumpkin"]
GLUE = ["a", "an", "of", "with", "and", "the", "on", "for", "in"]
COLOURS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "white", "grey", "black", "brown", "gold", "silver"]
COLOUR_TABLE = {
    "red": (200, 45, 45), "orange": (230, 130, 40), "yellow": (235, 210, 70), "green": (70, 165, 80),
    "teal": (55, 160, 165), "blue": (55, 95, 200), "purple": (130, 75, 185), "pink": (225, 130, 175),
    "white": (235, 235, 235), "grey": (145, 145, 150), "black": (45, 45, 50), "brown": (125, 85, 55),
    "gold": (220, 175, 60), "silver": (195, 200, 210),
}

ARGS = None
WORKER_ARCHIVES: dict[str, object] = {}
WORKER_GRID = 32


# ---------------------------------------------------------------- text

def fnv1a(text: str) -> int:
    value = 0x811C9DC5
    for byte in text.encode("utf-8"):
        value = ((value ^ byte) * 0x01000193) & 0xFFFFFFFF
    return value


def subword_ids(word: str, buckets: int) -> list[int]:
    """Match electron/ownVoxelModel.ts: insertion order, duplicates removed, 1-based ids."""
    if buckets <= 0:
        return []
    padded = f"^{word}$"
    seen: list[int] = []
    for index in range(len(padded) - 2):
        token = 1 + (fnv1a(padded[index:index + 3]) % buckets)
        if token not in seen:
            seen.append(token)
    return seen


def build_vocab(buckets: int = 512) -> list[str]:
    """Exactly the app's vocabulary: <unk>, the sub-word buckets, then the word list.

    Corpus words are deliberately not appended: inference can only emit these ids, so extra rows
    would be dead weight and would shift no index the app can reach.
    """
    words = ["<unk>"] + [f"#{i}" for i in range(buckets)]
    for group in (SHAPES, COLOURS, MATERIALS, EXTRA, OBJECTS, GLUE):
        for word in group:
            if word not in words:
                words.append(word)
    return words


class Tokeniser:
    def __init__(self, vocab: list[str], buckets: int):
        self.index = {word: i for i, word in enumerate(vocab)}
        self.buckets = buckets

    def encode(self, text: str) -> list[int]:
        """Exact port of the app's tokenise(): same words, order, subword fill and cap."""
        import re

        tokens: list[int] = []
        for word in re.findall(r"[a-z0-9]{2,}", str(text).lower()):
            if len(tokens) >= 16:
                break
            known = self.index.get(word)
            if known is not None:
                tokens.append(known)
                continue
            pieces = subword_ids(word, self.buckets) if self.buckets > 0 else []
            if pieces:
                tokens.extend(pieces[:max(1, 16 - len(tokens))])
            else:
                tokens.append(0)
        if not tokens:
            tokens.append(0)
        return tokens[:16]


def scene_identities(summary: dict | None, fallback) -> list[str]:
    """One identity rule for the validation split: source ids, or captions if absent."""
    identities = [str(value) for value in ((summary or {}).get("ids") or [])]
    return identities if len(identities) == len(fallback) else [str(value) for value in fallback]


# ---------------------------------------------------------------- data

def read_ascii_ply(raw_bytes: bytes):
    end = raw_bytes.find(b"end_header")
    if end < 0:
        return None
    header = raw_bytes[:end].decode("ascii", "ignore")
    lines = header.splitlines()
    if len(lines) > 1 and "binary" in lines[1]:
        return None
    count, props = 0, []
    for line in lines:
        if line.startswith("element vertex"):
            count = int(line.split()[-1])
        elif line.startswith("property"):
            props.append(line.split()[-1])
    body = raw_bytes[raw_bytes.find(b"\n", end) + 1:].decode("ascii", "ignore")
    values = np.fromstring(body, sep=" ")
    if values.size < count * len(props):
        return None
    values = values[: count * len(props)].reshape(count, len(props))
    index = {name: i for i, name in enumerate(props)}
    if not {"x", "y", "z"} <= index.keys():
        return None
    rgb = [index.get("red", index.get("r", 0)), index.get("green", index.get("g", 0)), index.get("blue", index.get("b", 0))]
    return np.stack([values[:, index["x"]], values[:, index["y"]], values[:, index["z"]],
                     values[:, rgb[0]], values[:, rgb[1]], values[:, rgb[2]]], axis=1)


def voxelise(points, grid: int, colour_grid: int):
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
    from scipy import ndimage

    solid = ndimage.binary_fill_holes(ndimage.binary_closing(occupancy, structure=np.ones((3, 3, 3)), iterations=1))
    if solid.sum() < 200 or solid.sum() > grid ** 3 * 0.8:
        return None
    safe = np.maximum(counts, 1)
    colours = colour_sum / safe[..., None]
    # PLY colours are usually 0..255 bytes, but some packs store 0..1 floats, and a file with no
    # colour properties arrives as zeros. Dividing those by 255 produced near-black scenes with
    # no colour signal; scale and fall back instead.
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


def worker_init(paths, grid):
    # Windows spawns workers, so anything they need is passed here, never via globals set in main.
    # Imported here rather than at module load: a cached corpus needs no archive reader, and a
    # portable runtime can be replaced while the app is updating. Training should still run from
    # the cache instead of dying on an import it never uses.
    import zipfile

    global WORKER_ARCHIVES, WORKER_GRID
    WORKER_ARCHIVES = {path: zipfile.ZipFile(path) for path in paths}
    WORKER_GRID = grid


def process_member(job):
    zip_path, member, caption = job
    raw = WORKER_ARCHIVES[zip_path].read(member)
    points = read_ascii_ply(raw)
    if points is None or len(points) < 50:
        return None
    result = voxelise(points, WORKER_GRID, WORKER_GRID // 2)
    if result is None:
        return None
    # The source object id is the library identity: two objects may share a caption.
    return result[0], result[1], caption, os.path.basename(member)[:-4]


def download_shard(shard: int, folder: str) -> str:
    """Resumable download using Python's own URL stack, so a PC without curl works too."""
    import urllib.request

    os.makedirs(folder, exist_ok=True)
    target = os.path.join(folder, f"abo_{shard:02d}.zip")
    if os.path.exists(target) and os.path.getsize(target) > 1_000_000_000:
        print(f"  cached {target} ({os.path.getsize(target) / 1e9:.2f} GB)")
        return target
    started = time.time()
    existing = os.path.getsize(target) if os.path.exists(target) else 0
    headers = {"Range": f"bytes={existing}-"} if existing else {}
    print(f"  downloading shard {shard} ..." + (f" resuming at {existing / 1e9:.2f} GB" if existing else ""))
    request = urllib.request.Request(BASE_URL.format(shard), headers=headers)
    with urllib.request.urlopen(request, timeout=120) as response:
        # A server that ignores Range returns 200; start the file over in that case.
        mode = "ab" if existing and getattr(response, "status", 200) == 206 else "wb"
        written = 0
        with open(target, mode) as handle:
            while True:
                chunk = response.read(8 * 1024 * 1024)
                if not chunk:
                    break
                handle.write(chunk)
                written += len(chunk)
                if written and written % (512 * 1024 * 1024) < len(chunk):
                    print(f"    {written / 1e9:.2f} GB downloaded")
    size = os.path.getsize(target)
    if size < 1_000_000:
        raise RuntimeError(f"shard {shard} downloaded only {size} bytes")
    print(f"  shard {shard} in {time.time() - started:.0f}s ({size / 1e9:.2f} GB)")
    return target


def load_captions() -> dict[str, str]:
    import urllib.request

    raw = urllib.request.urlopen(CAPTIONS_URL, timeout=120).read().decode("utf-8", "ignore")
    captions = {}
    for row in csv.reader(io.StringIO(raw)):
        if len(row) < 3 or row[0] == "uid":
            continue
        text = row[2].strip()
        if not text:
            continue
        short = text.split(". ")[0].rstrip(".")[:120]
        for prefix in ("A 3D model of ", "3D model of ", "An image of "):
            if short.startswith(prefix):
                short = short[len(prefix):]
        captions[row[0].strip()] = short
    return captions


def real_corpus():
    # The cache is the whole corpus already: never download a shard again to use it.
    if os.path.exists(ARGS.cache):
        return load_cache()
    import zipfile

    captions = load_captions()
    print(f"captions: {len(captions):,}")
    zips = [download_shard(shard, ARGS.data) for shard in ARGS.shard_list]
    jobs = []
    for zip_path in zips:
        with zipfile.ZipFile(zip_path) as archive:
            for member in archive.namelist():
                if not member.lower().endswith(".ply"):
                    continue
                caption = captions.get(os.path.basename(member)[:-4])
                if caption:
                    jobs.append((zip_path, member, caption))
    print(f"{len(jobs):,} point clouds queued")
    started = time.time()
    occupancies, colours, texts, ids, views = [], [], [], [], []
    with ProcessPoolExecutor(max_workers=ARGS.workers, initializer=worker_init, initargs=(zips, ARGS.grid)) as pool:
        for done, result in enumerate(pool.map(process_member, jobs, chunksize=25), 1):
            if result is None:
                continue
            occupancies.append(result[0])
            colours.append(result[1])
            texts.append(result[2])
            ids.append(result[3])
            views.append(render_views(result[0], result[1]))
            if done % 1000 == 0:
                print(f"  {done}/{len(jobs)} kept {len(texts)} {time.time() - started:.0f}s")
    occ = np.stack(occupancies)
    col = np.stack(colours)
    save_cache(occ, col, texts, ids, np.stack(views))
    print(f"voxelised {occ.shape} in {time.time() - started:.0f}s, cached")
    if not ARGS.keep_zip:
        for zip_path in zips:
            try:
                os.remove(zip_path)
            except OSError:
                pass
        print("removed the source shards; the cache replaces them")
    return occ, col, texts


def read_cache(path: str):
    """Reads either cache layout: packed bits + float16 (new) or raw bool + float32 (old).

    Kept separate from ``load_cache`` so a trainer can open a second corpus - a real-caption
    anchor stream beside a mixed replay cache - without swapping the process-wide ``ARGS.cache``.
    """
    saved = np.load(path, allow_pickle=False)
    occ, col = saved["occ"], saved["col"]
    if "packed" in saved.files:
        shape = tuple(int(v) for v in saved["shape"])
        # save_scenes stores the whole batch shape; the lazy store writes a single scene shape.
        # Both pack one scene per row, so the row length is the product of the last three axes.
        cells = int(np.prod(shape[-3:]))
        occ = np.unpackbits(occ, axis=1)[:, :cells].reshape(len(occ), *shape[-3:]).astype(bool)
        # Keep the cache's half-precision colours. Scenes converts one augmented sample at a
        # time, so a large corpus does not need a full float32 duplicate in memory.
        col = np.asarray(col, dtype=np.float16)
    return occ, col, [str(t) for t in saved["texts"]]


def load_cache():
    """Reads the cache selected by ``ARGS.cache``."""
    occ, col, texts = read_cache(ARGS.cache)
    print(f"cache hit: {ARGS.cache} {occ.shape} "
          f"({(occ.nbytes + col.nbytes) / 1e6:.0f} MB decoded)")
    return occ, col, texts


def save_cache(occ, col, texts, ids=None, views=None) -> None:
    """Storage-lean cache: occupancy packed to bits, colour as float16, then compressed.

    Decoding restores exact 0/1 occupancy; colours keep ~3 decimal places, far below what the
    32³/16³ model can express, so nothing visible changes. Each row also stores the source
    object id and four rendered reference angles, so the item has a description, a reference
    image, several views and its matching voxel mesh.
    """
    packed = np.packbits(occ.reshape(len(occ), -1).astype(np.uint8), axis=1)
    if views is None:
        views = np.stack([render_views(occ[index], col[index]) for index in range(len(occ))])
    if not ids:
        ids = ["text:" + text for text in texts]
    np.savez_compressed(
        ARGS.cache,
        occ=packed,
        col=col.astype(np.float16),
        texts=np.array(texts),
        ids=np.array(ids),
        views=np.asarray(views, dtype=np.uint8),
        shape=np.array(occ.shape),
        packed=np.array([1]),
    )
    size = os.path.getsize(ARGS.cache) / 1e6
    print(f"cache written: {size:.1f} MB (was about {len(occ) * 32768 * 5 / 1e6:.0f} MB uncompressed)")


def synthetic_corpus(count: int):
    """Self-test corpus: procedural shapes, no download. Only used to prove the pipeline."""
    rng = np.random.default_rng(0)
    axis = (np.arange(ARGS.grid) + 0.5) / ARGS.grid - 0.5
    x, y, z = np.meshgrid(axis, axis, axis, indexing="ij")
    out_occ, out_col, texts = [], [], []
    for _ in range(count):
        shape = str(rng.choice(SHAPES))
        colour = str(rng.choice(COLOURS))
        radius, height = rng.uniform(0.2, 0.36), rng.uniform(0.24, 0.42)
        if shape == "cube":
            field = 1.0 - np.maximum.reduce([np.abs(x) / radius, np.abs(y) / height, np.abs(z) / radius])
        elif shape == "torus":
            field = radius * 0.45 - np.sqrt((np.sqrt(x ** 2 + z ** 2) - radius * 1.2) ** 2 + y ** 2)
        elif shape == "cylinder":
            field = np.minimum(radius - np.sqrt(x ** 2 + z ** 2), height - np.abs(y))
        else:
            field = radius - np.sqrt(x ** 2 + y ** 2 + z ** 2)
        occupancy = (field > 0).astype(np.float32)
        rgb = np.array(COLOUR_TABLE[colour], dtype=np.float32) / 255.0
        step = ARGS.grid // (ARGS.grid // 2)
        coarse = occupancy.reshape(ARGS.grid // 2, step, ARGS.grid // 2, step, ARGS.grid // 2, step).mean(axis=(1, 3, 5))
        out_occ.append(occupancy)
        out_col.append((coarse[..., None] * rgb).astype(np.float32))
        texts.append(f"a {colour} {shape}")
    return np.stack(out_occ), np.stack(out_col), texts


# ---------------------------------------------------------------- model

def texture_360(occ, colour, width: int, height: int):
    """Cylindrical colour panorama from the full 360° point-cloud colours.

    Colours are accumulated in float32 even when the cache stores float16, so the panorama is
    exactly what the old float32 cache produced.

    Every occupied voxel contributes its colour to the column and row where a camera at that
    azimuth and height would see it. Averaging removes depth noise while keeping front, sides and
    back distinct; empty bins stay black and tell the model there was no material there.
    """
    grid = occ.shape[0]
    colour = np.asarray(colour, dtype=np.float32)
    colour_grid = colour.shape[0]
    scale = max(1, grid // colour_grid)
    texture = np.zeros((height, width, 3), dtype=np.float32)
    counts = np.zeros((height, width), dtype=np.float32)
    xs, ys, zs = np.nonzero(occ)
    if xs.size:
        # Column 0 is the centre of the front view (the same convention as buildWrapAtlas).
        theta = np.arctan2(xs - (grid - 1) / 2.0, zs - (grid - 1) / 2.0)
        columns = ((theta + math.pi) / (2 * math.pi) * width).astype(np.int32) % width
        rows = np.clip(((grid - 1 - ys) * height // grid).astype(np.int32), 0, height - 1)
        sampled = colour[
            np.clip(xs // scale, 0, colour_grid - 1),
            np.clip(ys // scale, 0, colour_grid - 1),
            np.clip(zs // scale, 0, colour_grid - 1),
        ]
        for channel in range(3):
            np.add.at(texture[:, :, channel], (rows, columns), sampled[:, channel])
        np.add.at(counts, (rows, columns), 1)
        texture /= np.maximum(counts, 1)[:, :, None]
    return texture


def build_model(vocab_size: int, out: int):
    hidden, embed = ARGS.hidden, ARGS.embed
    image_side = ARGS.image_size
    image_cells = image_side * image_side * ARGS.image_channels
    texture_cells = ARGS.texture_width * ARGS.texture_height * 3

    class Model(nn.Module):
        def __init__(self):
            super().__init__()
            self.embedding = nn.Embedding(vocab_size, embed, padding_idx=0)
            # Learned token attention replaces flat mean pooling. Zero initialisation makes it
            # start as the old uniform mean, so a v3 checkpoint can be continued unchanged.
            self.attn = nn.Linear(embed, 1)
            nn.init.zeros_(self.attn.weight)
            nn.init.zeros_(self.attn.bias)
            self.fc1 = nn.Linear(embed, hidden)
            # Residual capacity starts switched off (zero), then learns a correction rather than
            # replacing the text features. This preserves a v3 model's initial predictions.
            self.fc2 = nn.Linear(hidden, hidden)
            nn.init.zeros_(self.fc2.weight)
            nn.init.zeros_(self.fc2.bias)
            # Additive image branch: an existing text model keeps working untouched because
            # these weights start at zero. Text is dropped on some batches so the branch
            # cannot just ignore the silhouette and let the prompt explain the shape.
            self.image = nn.Linear(image_cells, hidden)
            nn.init.zeros_(self.image.weight)
            nn.init.zeros_(self.image.bias)
            # 360° colour branch. Also starts at zero, so continuing a v4 checkpoint starts with
            # exactly the old predictions while the trainer learns how to use the texture data.
            self.texture = nn.Linear(texture_cells, hidden)
            nn.init.zeros_(self.texture.weight)
            nn.init.zeros_(self.texture.bias)
            self.smooth = nn.Linear(hidden, out["smooth"])
            self.block = nn.Linear(hidden, out["block"])

        def forward(self, tokens, image, image_mask=None, texture=None, texture_mask=None, heads="both"):
            # Training one head at a time skips the other head's projection. The smooth head is
            # 32³ + colour logits, several times the block head, so not computing it on a block
            # step is real work saved rather than a rearrangement.

            mask = tokens.ne(0)
            embedded = self.embedding(tokens)
            scores = self.attn(embedded).squeeze(-1).masked_fill(~mask, -1e4)
            weights = torch.softmax(scores, dim=1) * mask.float()
            weights = weights / weights.sum(1, keepdim=True).clamp(min=1.0)
            pooled = (embedded * weights.unsqueeze(-1)).sum(1)
            hidden_state = F.relu(self.fc1(pooled))
            hidden_state = hidden_state + F.relu(self.fc2(hidden_state))
            # Masking the whole branch, including its bias, matches inference when the app has
            # no reference silhouette. Dropping only the pixels would still leak the bias.
            image_state = self.image(image)
            if image_mask is not None:
                image_state = image_state * image_mask
            hidden_state = hidden_state + image_state
            if texture is not None:
                texture_state = self.texture(texture)
                if texture_mask is not None:
                    texture_state = texture_state * texture_mask
                hidden_state = hidden_state + texture_state
            if heads == "smooth":
                return self.smooth(hidden_state), None
            if heads == "block":
                return None, self.block(hidden_state)
            return self.smooth(hidden_state), self.block(hidden_state)

    return Model()


def silhouette(occ, size: int):
    """Front view of a voxel grid, cropped to the trainer's square silhouette frame."""
    front = np.asarray(occ).max(axis=2).T[::-1]
    if front.shape != (size, size):
        rows = np.minimum(front.shape[0] - 1, (np.arange(size) * front.shape[0] / size).astype(np.int32))
        cols = np.minimum(front.shape[1] - 1, (np.arange(size) * front.shape[1] / size).astype(np.int32))
        front = front[rows][:, cols]
    return front.astype(np.float32)


def image_input(occ, size: int, channels: int):
    """The image branch input: front only, or front/right/rear in app inference order."""
    front = silhouette(occ, size)
    if channels <= 1:
        return front.reshape(-1)
    # Camera on the object's right looks down X; rotate the volume so the same silhouette
    # implementation sees [Y, Z, X]. The rear is the mirrored front view.
    right = silhouette(np.transpose(np.asarray(occ), (1, 2, 0)), size)
    rear = silhouette(np.asarray(occ)[:, :, ::-1], size)
    return np.concatenate([front, right, rear], axis=0).reshape(-1)


# ---------------------------------------------------------------- frame

FRAME_LEGACY = "legacy"
FRAME_CENTRED = "centred"
FRAME = FRAME_LEGACY


def set_frame(name: str) -> str:
    """Choose the voxel frame this process consumes.

    "legacy" is the library's own frame: the corpus was voxelised with each object anchored at
    the low corner of its longest axis, so where a scene sat in the grid and how big it was were
    part of what the model learned. "centred" normalises every sample into one canonical frame
    first, which makes a translated or rescaled scene the same shape. A checkpoint records the
    frame it trained with and a pass must reuse it: mixing frames silently changes every target.
    """
    global FRAME
    name = str(name).strip().lower()
    FRAME = FRAME_CENTRED if name in {"centred", "centered", "canonical"} else FRAME_LEGACY
    return FRAME


def canonical_volume(occupancy, colour=None):
    """The one shared centring/scaling rule for every voxel consumer.

    The occupied bounding box is moved to the middle of the grid and its longest side is scaled
    to the same inner margin the corpus voxeliser uses, keeping the aspect ratio. Sampling is
    nearest-neighbour through one forward mapping, so a translated scene - and an exactly
    rescaled one - lands on the same cells and yields the same shape. An empty volume stays
    empty, and a colour grid is sampled through the same mapping at its own cell centres.

    Returns ``(occupancy, colour)``; colour is ``None`` when it was not supplied.
    """
    solid = np.asarray(occupancy).astype(bool)
    if solid.ndim != 3 or len(set(solid.shape)) != 1:
        raise ValueError(f"occupancy must be a cube, got {solid.shape}")
    size = int(solid.shape[0])
    source_colour = None if colour is None else np.asarray(colour, dtype=np.float32)
    if not solid.any():
        empty = np.zeros((size, size, size), dtype=bool)
        return empty, (None if source_colour is None else np.zeros_like(source_colour))

    occupied = np.nonzero(solid)
    lo = np.array([int(axis.min()) for axis in occupied])
    hi = np.array([int(axis.max()) for axis in occupied])
    extent = hi - lo + 1
    inner = max(1, size - 4)
    scale = inner / float(extent.max())
    target = np.maximum(1, np.rint(extent * scale).astype(np.int64))
    start = (size - target) // 2

    indices = []
    for axis in range(3):
        steps = (np.arange(int(target[axis])) + 0.5) * extent[axis] / float(target[axis])
        indices.append(lo[axis] + np.minimum(extent[axis] - 1, np.floor(steps).astype(np.int64)))
    out = np.zeros((size, size, size), dtype=bool)
    out[start[0]:start[0] + target[0],
        start[1]:start[1] + target[1],
        start[2]:start[2] + target[2]] = solid[np.ix_(*indices)]

    if source_colour is None:
        return out, None
    colour_grid = int(source_colour.shape[0])
    colour_indices = []
    for axis in range(3):
        centres = (np.arange(colour_grid) + 0.5) * size / float(colour_grid)
        offset = np.rint(centres).astype(np.int64) - start[axis]
        inside = (offset >= 0) & (offset < target[axis])
        source_voxel = np.full(colour_grid, lo[axis], dtype=np.int64)
        if inside.any():
            source_voxel[inside] = lo[axis] + np.minimum(
                extent[axis] - 1,
                np.floor((offset[inside] + 0.5) * extent[axis] / float(target[axis])).astype(np.int64),
            )
        colour_indices.append(np.clip((source_voxel * colour_grid) // size, 0, colour_grid - 1))
    return out, np.asarray(source_colour[np.ix_(*colour_indices)], dtype=np.float32)


SHORT_PROMPT_STOP = {
    "a", "an", "the", "of", "with", "and", "or", "for", "in", "on", "to", "from", "by",
    "this", "that", "into", "over", "under", "at", "as", "is", "are", "its", "their",
}


def short_prompts(text: str) -> list[str]:
    """Subject-phrase variants of a public caption, for short user prompts.

    ABO captions are full sentences ("King size 3D bed model with a tufted..."), while a user
    often asks for "a wooden barrel". Training only on the full sentence leaves the text branch
    without examples of the short wording. These variants keep the same scene and its label,
    but clip the descriptive tail at a natural clause boundary. Nothing is invented and no
    subject is mapped to a hand-written shape: the geometry is still the caption's own scene.
    """
    value = re.sub(r"\s+", " ", str(text)).strip()
    if not value:
        return []
    head = re.split(
        r"\b(?:with|featuring|that|which|including|made of|consisting of|showing|depicting|used for|designed for)\b|[,;:(]",
        value,
        maxsplit=1,
        flags=re.IGNORECASE,
    )[0].strip(" .,;:-–—")
    variants: list[str] = []
    if len(head.split()) >= 3:
        variants.append(head)
    words = value.split()
    for count in (10, 7, 5):
        candidate = " ".join(words[:count]).strip(" .,;:-–—")
        if candidate and candidate.lower() not in {item.lower() for item in variants}:
            variants.append(candidate)
    cleaned: list[str] = []
    for candidate in variants:
        tokens = candidate.split()
        while tokens and tokens[-1].lower().strip(".,;:") in SHORT_PROMPT_STOP:
            tokens.pop()
        candidate = " ".join(tokens).strip(" .,;:-–—")
        if candidate and candidate.lower() not in {item.lower() for item in cleaned}:
            cleaned.append(candidate)
    return cleaned[:4]


class SceneStore:
    """Disk-backed corpus with one zlib-compressed row per scene.

    The old cache decompressed every occupancy and colour array into RAM before the first step.
    That put a hard ceiling on corpus size. This store keeps only SQLite page cache and the
    current sample in memory, so adding scenes grows disk use (about 2 KB/scene compressed), not
    the training process. The scene bytes and token ids are exactly the cache's values.
    """

    VERSION = 1

    def __init__(self, path: str):
        self.path = path
        self.conn = sqlite3.connect(path, check_same_thread=False)
        try:
            self.conn.execute("PRAGMA query_only = ON")
            meta = dict(self.conn.execute("SELECT key, value FROM meta"))
            self.count = int(meta.get("count", 0))
            self.shape = tuple(int(part) for part in meta["shape"].split(","))
            self.colour_shape = tuple(int(part) for part in meta["colour_shape"].split(","))
        except (sqlite3.Error, KeyError, ValueError):
            # A zero-byte file from an interrupted build, or an older store layout, must not keep
            # a Windows handle open: the caller is about to replace this path.
            self.conn.close()
            raise
        self.volume = int(np.prod(self.shape))
        self.colour_volume = int(np.prod(self.colour_shape))

    def __len__(self):
        return self.count

    def get(self, index: int):
        """Return (occupancy bool grid, float16 colour grid, token ids) for one scene."""
        row = self.conn.execute(
            "SELECT occ, col, tokens FROM scenes WHERE id = ?", (int(index),)
        ).fetchone()
        if row is None:
            raise IndexError(index)
        occ_bytes, col_bytes, token_bytes = row
        occ = np.unpackbits(np.frombuffer(zlib.decompress(occ_bytes), dtype=np.uint8))
        occ = occ[: self.volume].reshape(self.shape).astype(bool)
        col = np.frombuffer(zlib.decompress(col_bytes), dtype=np.float16).reshape(self.colour_shape)
        tokens = np.frombuffer(token_bytes, dtype=np.uint16).astype(np.int64).tolist()
        return occ, col, tokens

    def close(self) -> None:
        try:
            self.conn.close()
        except sqlite3.Error:
            pass


def scene_store_path(cache: str) -> str:
    return os.path.splitext(cache)[0] + ".sqlite"


def _append_scenes(path: str, cache: str, summary: dict, tokeniser: Tokeniser, start: int) -> bool:
    """Append only the rows the store does not have yet. Memory stays flat."""
    expected = summary["count"] - start
    connection = sqlite3.connect(path)
    try:
        connection.execute("PRAGMA journal_mode = OFF")
        connection.execute("PRAGMA synchronous = OFF")
        # A previous interrupted append may have inserted part of this suffix. Replacing the
        # suffix before inserting again makes the append idempotent.
        connection.execute("DELETE FROM scenes WHERE id >= ?", (start,))
        rows = []
        written = 0
        texts = summary["texts"][start:]
        occupancy_rows = iter_occupancy(cache, skip=start, packed=summary["packed"])
        colour_rows = iter_colours(cache, skip=start)
        for occ_bytes, col_bytes, text in zip(occupancy_rows, colour_rows, texts):
            index = start + written
            token_bytes = np.asarray(tokeniser.encode(text), dtype=np.uint16).tobytes()
            rows.append((index, zlib.compress(occ_bytes, 6), zlib.compress(col_bytes, 6),
                         token_bytes, str(text)))
            written += 1
            if len(rows) >= 256:
                connection.executemany("INSERT INTO scenes VALUES (?, ?, ?, ?, ?)", rows)
                rows.clear()
        if rows:
            connection.executemany("INSERT INTO scenes VALUES (?, ?, ?, ?, ?)", rows)
        if written != expected:
            raise ValueError(f"read {written:,} new rows, expected {expected:,}")
        connection.executemany("UPDATE meta SET value = ? WHERE key = ?", [
            (str(summary["count"]), "count"),
            (str(os.path.getsize(cache)), "source_size"),
            (str(os.stat(cache).st_mtime_ns), "source_mtime_ns"),
        ])
        connection.commit()
        print(f"scene store extended: {written:,} new rows ({summary['count']:,} total)", flush=True)
        return True
    except (sqlite3.Error, OSError, ValueError) as error:
        print(f"scene store append failed ({error}); rebuilding", flush=True)
        try:
            connection.rollback()
        except sqlite3.Error:
            pass
        return False
    finally:
        connection.close()


def _touch_store(path: str, cache: str) -> None:
    connection = sqlite3.connect(path)
    try:
        connection.executemany("UPDATE meta SET value = ? WHERE key = ?", [
            (str(os.path.getsize(cache)), "source_size"),
            (str(os.stat(cache).st_mtime_ns), "source_mtime_ns"),
        ])
        connection.commit()
    finally:
        connection.close()


def _build_scene_store(path: str, cache: str, summary: dict, tokeniser: Tokeniser) -> SceneStore:
    """Build the lazy corpus by streaming rows, so a large library never loads as arrays."""
    temporary = path + ".tmp"
    try:
        os.remove(temporary)
    except OSError:
        pass
    connection = sqlite3.connect(temporary)
    connection.execute("PRAGMA journal_mode = OFF")
    connection.execute("PRAGMA synchronous = OFF")
    connection.executescript(
        "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);"
        "CREATE TABLE scenes (id INTEGER PRIMARY KEY, occ BLOB NOT NULL, col BLOB NOT NULL, "
        "tokens BLOB NOT NULL, caption TEXT NOT NULL);"
    )
    meta = {
        "version": str(SceneStore.VERSION),
        "count": str(summary["count"]),
        "shape": ",".join(str(part) for part in summary["grid_shape"]),
        "colour_shape": ",".join(str(part) for part in summary["colour_shape"]),
        "source_size": str(os.path.getsize(cache)),
        "source_mtime_ns": str(os.stat(cache).st_mtime_ns),
    }
    connection.executemany("INSERT INTO meta(key, value) VALUES (?, ?)", meta.items())
    rows = []
    written = 0
    occupancy_rows = iter_occupancy(cache, packed=summary["packed"])
    colour_rows = iter_colours(cache)
    for index, (occ_bytes, col_bytes, text) in enumerate(zip(occupancy_rows, colour_rows, summary["texts"])):
        token_bytes = np.asarray(tokeniser.encode(text), dtype=np.uint16).tobytes()
        rows.append((index, zlib.compress(occ_bytes, 6), zlib.compress(col_bytes, 6),
                     token_bytes, str(text)))
        written += 1
        if len(rows) >= 256:
            connection.executemany("INSERT INTO scenes VALUES (?, ?, ?, ?, ?)", rows)
            rows.clear()
    if rows:
        connection.executemany("INSERT INTO scenes VALUES (?, ?, ?, ?, ?)", rows)
    if written != summary["count"]:
        connection.close()
        raise ValueError(f"read {written:,} rows, expected {summary['count']:,}")
    connection.commit()
    connection.close()
    os.replace(temporary, path)
    print(f"scene store built: {path} ({os.path.getsize(path) / 1e6:.1f} MB for "
          f"{summary['count']:,} scenes)", flush=True)
    return SceneStore(path)


def open_scene_store(cache: str, tokeniser: Tokeniser | None = None) -> SceneStore:
    """Open the lazy corpus, extending it in place when new scenes were merged.

    The old implementation rebuilt the whole SQLite mirror from a fully decoded npz whenever
    the cache changed. That put a RAM ceiling on the library and re-read every scene after every
    refresh. An append-only library only needs the new rows, so this keeps the existing rows and
    streams the suffix in. A trim or a layout change still rebuilds, but that rebuild is streaming
    too.
    """
    path = scene_store_path(cache)
    if tokeniser is None:
        tokeniser = Tokeniser(build_vocab(512), 512)
    summary = cache_summary(cache)
    if summary is None:
        raise FileNotFoundError(cache)

    store = None
    try:
        store = SceneStore(path)
    except (sqlite3.Error, OSError, KeyError, ValueError):
        store = None

    if store is not None:
        try:
            meta = dict(store.conn.execute("SELECT key, value FROM meta"))
            same_layout = (
                int(meta.get("version", 0)) == store.VERSION
                and store.shape == summary["grid_shape"]
                and store.colour_shape == summary["colour_shape"]
            )
            first = store.conn.execute("SELECT caption FROM scenes WHERE id = 0").fetchone()
            first_matches = first is not None and summary["texts"] and first[0] == summary["texts"][0]
            if store.count > 0 and same_layout and first_matches:
                if store.count == summary["count"]:
                    if (int(meta.get("source_size", -1)) == os.path.getsize(cache)
                            and int(meta.get("source_mtime_ns", -1)) == os.stat(cache).st_mtime_ns):
                        return store
                    store.close()
                    _touch_store(path, cache)
                    return SceneStore(path)
                if store.count < summary["count"]:
                    start = store.count
                    store.close()
                    if _append_scenes(path, cache, summary, tokeniser, start):
                        return SceneStore(path)
            else:
                store.close()
        except (sqlite3.Error, OSError, ValueError):
            store.close()

    return _build_scene_store(path, cache, summary, tokeniser)


class Scenes(Dataset):
    def __init__(self, occ, col, tokeniser: Tokeniser, aug: int, indices=None, textures=None, override_tokens=None, blocks=True, store: SceneStore | None = None,
                 captions=None, short_prompt: float = 0.0):
        # A focused pass keeps the target wording while borrowing shapes from related scenes.
        self.override_tokens = override_tokens
        self.store = store
        # Short prompts are sampled from the same public captions the scenes were trained with.
        # This is augmentation, not a second corpus: the shape and its label stay paired.
        self.short_prompt = min(1.0, max(0.0, float(short_prompt)))
        self.short_tokens = None
        if store is not None:
            self.occ = self.col = None
            self.tokens = None
            length = len(store)
        else:
            self.tokens = [tokeniser.encode(text) for text in TEXTS]
            # Keep the compact cache dtypes (bool occupancy, float16 colour) as the shared backing
            # store. Casting the whole corpus to float32 here duplicated hundreds of MB and made a
            # large custom corpus needlessly expensive; each sample is converted below instead.
            self.occ = np.asarray(occ)
            self.col = np.asarray(col)
            length = len(self.occ)
        if self.override_tokens is None and self.short_prompt > 0:
            source_texts = captions if captions is not None else (TEXTS if store is None else None)
            if source_texts is not None and len(source_texts) == length:
                self.short_tokens = [
                    [tokeniser.encode(prompt) for prompt in short_prompts(text) if prompt]
                    for text in source_texts
                ]
                if not any(self.short_tokens):
                    self.short_tokens = None
        self.textures = textures
        self.aug = aug
        # The spatial U-Net never reads the coarse block fields; skipping them avoids two
        # 3D reductions per sample. Other trainers keep the default and unchanged tensors.
        self.blocks = blocks
        self.indices = np.arange(length) if indices is None else np.asarray(indices, dtype=np.int64)

    def __len__(self):
        return len(self.indices) * self.aug

    def __getitem__(self, i):
        position, variant = divmod(i, self.aug)
        base = int(self.indices[position])
        k, mirror = variant % 4, variant >= 4
        if self.store is not None:
            base_occ, base_col, base_tokens = self.store.get(base)
            occ = np.rot90(base_occ, k, axes=(0, 2))
            col = np.asarray(np.rot90(base_col, k, axes=(0, 2)), dtype=np.float32)
        else:
            base_tokens = self.tokens[base]
            occ = np.rot90(self.occ[base], k, axes=(0, 2))
            col = np.asarray(np.rot90(self.col[base], k, axes=(0, 2)), dtype=np.float32)
        # Train on the short wording a person actually types, while every target still comes
        # from its own public-caption scene. The model sees both the full ABO description and
        # the clipped subject phrase for the same geometry.
        if self.short_tokens is not None and np.random.random() < self.short_prompt:
            variants = self.short_tokens[base]
            if variants:
                base_tokens = variants[int(np.random.randint(len(variants)))]
        texture = None
        if self.textures is not None:
            texture = self.textures[base]
            if k:
                texture = np.roll(texture, k * texture.shape[1] // 4, axis=1)
            if mirror:
                texture = texture[:, ::-1]
        if mirror:
            occ = occ[:, :, ::-1]
            col = col[:, :, ::-1]
        if FRAME == FRAME_CENTRED:
            # One canonical frame for every sample, so position and size stop being part of the
            # label. The image, block grid and colour grid below all derive from this volume.
            occ, col = canonical_volume(occ, col)
        occ_float = np.asarray(occ, dtype=np.float32)
        image = image_input(occ_float, ARGS.image_size, ARGS.image_channels)
        block = block_col = None
        if self.blocks:
            ratio = ARGS.grid // BLOCK_GRID
            block = occ.reshape(BLOCK_GRID, ratio, BLOCK_GRID, ratio, BLOCK_GRID, ratio).max(axis=(1, 3, 5))
            ratio_col = (ARGS.grid // 2) // BLOCK_COLOUR
            block_col = col.reshape(BLOCK_COLOUR, ratio_col, BLOCK_COLOUR, ratio_col, BLOCK_COLOUR, ratio_col, 3).mean(axis=(1, 3, 5))
        tokens = torch.zeros(16, dtype=torch.long)
        values = (self.override_tokens if self.override_tokens is not None else base_tokens)[:16]
        tokens[: len(values)] = torch.tensor(values, dtype=torch.long)
        return (tokens,
                torch.from_numpy(occ_float.reshape(-1).copy()),
                torch.from_numpy(col.reshape(-1).copy()),
                torch.from_numpy(block.reshape(-1).astype(np.float32)) if block is not None else torch.zeros(0),
                torch.from_numpy(block_col.reshape(-1).astype(np.float32)) if block_col is not None else torch.zeros(0),
                torch.from_numpy(image.reshape(-1).copy()),
                torch.from_numpy(texture.reshape(-1).copy() if texture is not None else np.zeros(
                    ARGS.texture_width * ARGS.texture_height * 3, dtype=np.float32)))


def main() -> int:
    global ARGS, TEXTS, BLOCK_GRID, BLOCK_COLOUR
    parser = argparse.ArgumentParser()
    parser.add_argument("--steps", type=int, default=20000)
    parser.add_argument("--grid", type=int, default=32)
    parser.add_argument("--hidden", type=int, default=192)
    parser.add_argument("--embed", type=int, default=64)
    parser.add_argument("--image-size", type=int, default=32, help="side of the silhouette image input")
    parser.add_argument("--image-channels", type=int, default=3, choices=[1, 3], help="front silhouette, or front/right/rear views")
    parser.add_argument("--texture-width", type=int, default=32, help="columns in the 360° colour panorama")
    parser.add_argument("--texture-height", type=int, default=16, help="rows in the 360° colour panorama")
    parser.add_argument("--freeze-text", action="store_true", help="train only the image branch, leaving the text model untouched")
    parser.add_argument("--batch", type=int, default=64, help="per-GPU batch")
    parser.add_argument("--accum", type=int, default=1, help="gradient accumulation steps")
    parser.add_argument("--amp", choices=["off", "fp16", "bf16"], default="fp16")
    parser.add_argument("--compile", action="store_true", help="torch.compile the model (CUDA only, slow first step)")
    parser.add_argument("--loader-workers", type=int, default=4)
    parser.add_argument("--lr", type=float, default=1.2e-3)
    parser.add_argument("--warmup", type=float, default=0.03, help="fraction of steps spent ramping the learning rate up")
    parser.add_argument("--eval-every", type=int, default=500, help="validation interval in steps; 0 only checks at the end")
    parser.add_argument("--val-fraction", type=float, default=0.05, help="held-out share of scenes used to pick the best checkpoint")
    parser.add_argument("--text-dropout", type=float, default=0.25, help="share of batches trained image-only")
    parser.add_argument("--image-dropout", type=float, default=0.25, help="share of batches trained without a silhouette, matching text-only generation")
    parser.add_argument("--texture-dropout", type=float, default=0.35, help="share of reference batches trained without the 360° texture input")
    parser.add_argument("--ema-decay", type=float, default=0.999, help="weight EMA; 0 disables it")
    parser.add_argument("--ema-every", type=int, default=1, help="update the EMA every N steps; the decay is rescaled so the average is unchanged")
    parser.add_argument("--duty", type=float, default=1.0, help="fraction of each step's compute time actually spent working; the rest sleeps, so the run can hold a small, steady share of one core")
    parser.add_argument("--minutes", type=float, default=0.0, help="wall-clock budget; 0 runs the full step count. A pass stops here, exports what it learned, and the app starts the next one")
    parser.add_argument("--shards", default="0", help="comma separated Cap3D shard numbers")
    parser.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 4)))
    parser.add_argument("--data", default="data")
    parser.add_argument("--cache", default="scenes_cache.npz")
    parser.add_argument("--out", default="own-model.json")
    parser.add_argument("--label", default="", help="internal run label, not shown as a public name")
    parser.add_argument("--display-name", default="", help="optional public contributor name; blank means Anonymous")
    parser.add_argument("--provider", default="local", help="label written into run-status.json")
    parser.add_argument("--no-status", action="store_true", help="skip writing run-status.json")
    parser.add_argument("--run-marker", default="", help="write this process's PID while the pass runs; the app uses it to avoid a duplicate trainer")
    parser.add_argument("--prepare-only", action="store_true", help="download and voxelise into the cache, then exit")
    parser.add_argument("--keep-zip", action="store_true", help="keep downloaded zips after the cache is built")
    parser.add_argument("--init-from", default="", help="app-format model.json to continue training from")
    parser.add_argument("--gpu-share", type=int, default=100, help="percent of this GPU's memory the run may use")
    parser.add_argument("--self-test", action="store_true")
    ARGS = parser.parse_args()

    def remove_run_marker() -> None:
        if not ARGS.run_marker:
            return
        try:
            os.remove(ARGS.run_marker)
        except OSError:
            pass

    if ARGS.run_marker:
        try:
            with open(ARGS.run_marker, "w", encoding="utf8") as marker:
                json.dump({"pid": os.getpid(), "started": time.time()}, marker)
            atexit.register(remove_run_marker)
        except OSError:
            pass

    BLOCK_GRID, BLOCK_COLOUR = 16, 8
    base_steps = 0
    ARGS.shard_list = [int(part) for part in ARGS.shards.split(",") if part.strip()]

    rank, world_size, local_rank = 0, 1, 0
    if int(os.environ.get("WORLD_SIZE", "1")) > 1:
        # torchrun --nproc_per_node=N, or one process per GPU on any multi-GPU box.
        dist.init_process_group(backend="nccl" if torch.cuda.is_available() else "gloo")
        rank = int(os.environ.get("RANK", "0"))
        world_size = int(os.environ.get("WORLD_SIZE", "1"))
        local_rank = int(os.environ.get("LOCAL_RANK", "0"))
        if torch.cuda.is_available():
            torch.cuda.set_device(local_rank)
    main_process = rank == 0

    gpus = torch.cuda.device_count() if torch.cuda.is_available() else 0
    device = torch.device(f"cuda:{local_rank}") if gpus else torch.device("cpu")
    if device.type == "cuda" and 0 < ARGS.gpu_share < 100:
        # Let the desktop keep most of the card while this run uses a slice of it.
        torch.cuda.set_per_process_memory_fraction(max(1, ARGS.gpu_share) / 100.0, device)
    gpu_name = torch.cuda.get_device_name(local_rank) if gpus else "CPU"
    if not gpus:
        try:
            import torch_directml  # AMD/Intel on Windows

            device = torch_directml.device()
            gpu_name = torch_directml.device_name(0).rstrip("\x00").strip() or "DirectML GPU"
        except Exception:
            pass
    if gpus and not world_size > 1:
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        torch.set_float32_matmul_precision("high")
    # The app passes a thread budget, not the whole machine. Apply it inside torch as well as
    # through OMP/MKL: otherwise OpenMP can still wake every core while the app is typing.
    try:
        torch.set_num_threads(max(1, int(ARGS.workers)))
        torch.set_num_interop_threads(1)
    except (RuntimeError, ValueError):
        pass
    if main_process:
        print(f"device {device} · gpus {gpus} · ranks {world_size} · grid {ARGS.grid} · steps {ARGS.steps:,} "
              f"· batch {ARGS.batch}x{ARGS.accum} · amp {ARGS.amp}")
    started = time.time()
    started_iso = datetime.now(timezone.utc).isoformat()
    status_path = os.path.join(os.path.dirname(os.path.abspath(ARGS.out)), "run-status.json")

    def write_status(steps_done: int, running_losses: dict, rate_value: float, note: str = "") -> None:
        """Small file next to the model; the app's Training panel discovers these in Downloads."""
        if ARGS.no_status:
            return
        payload = {
            "kind": "studioforge-run",
            "label": ARGS.label or "Anonymous",
            "displayName": (ARGS.display_name or "").strip()[:32],
            "provider": ARGS.provider,
            "gpu": gpu_name,
            "gpus": max(1, gpus),
            "steps": int(steps_done + base_steps),
            # The running averages can still be tensors on the training device; float() is the one
            # conversion every call site (including the final one) needs.
            "smooth": round(float(running_losses["smooth"]), 4) if "smooth" in running_losses else None,
            "block": round(float(running_losses["block"]), 4) if "block" in running_losses else None,
            "scenes": int(len(TEXTS)),
            "rate": round(float(rate_value), 2),
            "batch": ARGS.batch * ARGS.accum * world_size,
            "samplesPerSec": round(float(rate_value) * ARGS.batch * ARGS.accum * world_size, 1),
            "amp": ARGS.amp if use_amp else "off",
            "duty": round(float(ARGS.duty), 3),
            "cpuThreads": int(ARGS.workers),
            "updated": datetime.now(timezone.utc).isoformat(),
            "started": started_iso,
            "modelPath": os.path.abspath(ARGS.out),
            "note": note,
        }
        try:
            with open(status_path + ".tmp", "w", encoding="utf-8") as handle:
                json.dump(payload, handle)
            os.replace(status_path + ".tmp", status_path)
        except OSError:
            pass

    if ARGS.self_test:
        occ, col, texts = synthetic_corpus(24)
        aug = 1
    else:
        occ, col, texts = real_corpus()
        aug = 8
    TEXTS = texts
    print(f"scenes {occ.shape[0]:,} · augmented x{aug} · loaded in {time.time() - started:.0f}s")
    if ARGS.prepare_only:
        print(f"cache ready at {os.path.abspath(ARGS.cache)}; no training requested")
        if not ARGS.keep_zip:
            for zip_path in ([] if ARGS.self_test else [os.path.join(ARGS.data, f"abo_{s:02d}.zip") for s in ARGS.shard_list]):
                try:
                    os.remove(zip_path)
                    print(f"removed {zip_path} (the cache replaces it)")
                except OSError:
                    pass
        return 0

    vocab = build_vocab(512)
    tokeniser = Tokeniser(vocab, 512)
    assert len(vocab) == 606, f"vocabulary must match the app exactly, got {len(vocab)}"
    if main_process:
        print(f"building 360° textures {ARGS.texture_width}x{ARGS.texture_height} for {len(occ):,} scenes...")
    textures = np.empty((len(occ), ARGS.texture_height, ARGS.texture_width, 3), dtype=np.float32)
    for index in range(len(occ)):
        textures[index] = texture_360(occ[index], col[index], ARGS.texture_width, ARGS.texture_height)
    occ_cells = ARGS.grid ** 3
    colour_cells = (ARGS.grid // 2) ** 3 * 3
    out = {"smooth": occ_cells + colour_cells, "block": BLOCK_GRID ** 3 + BLOCK_COLOUR ** 3 * 3}

    model = build_model(len(vocab), out).to(device)
    if ARGS.init_from and os.path.exists(ARGS.init_from):
        try:
            with open(ARGS.init_from, encoding="utf-8") as handle:
                saved = json.load(handle)
            # Older app exports carry one extra base64 character at the end. Node ignores it;
            # Python refuses the whole string, so drop it before decoding.
            encoded = saved["weights"].strip()
            if len(encoded) % 4 == 1:
                encoded = encoded[:-1]
            encoded += "=" * (-len(encoded) % 4)
            blob = np.frombuffer(base64.b64decode(encoded), dtype=np.float32)
            saved_arch = str(saved.get("arch", ""))
            saved_version = int(saved.get("version", 0) or 0)
            saved_v4 = saved_arch == "attn-residual" or saved_version >= 4
            at = 0
            if saved_v4:
                load_order = (model.embedding.weight, model.attn.weight, model.attn.bias,
                              model.fc1.weight, model.fc1.bias, model.fc2.weight, model.fc2.bias,
                              model.smooth.weight, model.smooth.bias, model.block.weight, model.block.bias)
            else:
                # v3 has no attention or residual layer. Both stay zero-initialised, so the
                # upgraded model begins with exactly the old predictions and then improves them.
                load_order = (model.embedding.weight, model.fc1.weight, model.fc1.bias,
                              model.smooth.weight, model.smooth.bias, model.block.weight, model.block.bias)
            for tensor in load_order:
                count = tensor.numel()
                if blob.size < at + count:
                    raise ValueError(f"checkpoint is shorter than {tensor.shape}")
                tensor.data.copy_(torch.from_numpy(blob[at:at + count].copy()).view_as(tensor).to(tensor.device))
                at += count
            # A model trained with images also carries the branch at the end. Older files leave
            # it at zero, which is exactly the image-free behaviour.
            saved_image = saved.get("image") or {}
            saved_image_channels = int(saved_image.get("channels", 1) or 1)
            saved_image_cells = 0
            if isinstance(saved_image.get("size"), int) and saved_image.get("size") > 0:
                saved_image_cells = saved_image["size"] ** 2 * saved_image_channels
            if saved_image_cells and saved_image.get("size") == ARGS.image_size and saved_image_channels == ARGS.image_channels:
                for tensor in (model.image.weight, model.image.bias):
                    count = tensor.numel()
                    if blob.size < at + count:
                        break
                    tensor.data.copy_(torch.from_numpy(blob[at:at + count].copy()).view_as(tensor).to(tensor.device))
                    at += count
                print("continued with the image branch at", ARGS.image_size, "x", ARGS.image_size, "channels", ARGS.image_channels)
            elif saved_image_cells:
                # Existing checkpoints have one front-silhouette channel. Keep their exact front
                # behaviour by putting the old weights in the first channel of the new branch;
                # the rear/right channels start at zero and can learn without regressing the
                # installed model. This is an upgrade, not a fresh random image encoder.
                old_cells = saved_image_cells
                old_weight_count = ARGS.hidden * old_cells
                old_bias_count = ARGS.hidden
                if saved_image.get("size") == ARGS.image_size and saved_image_channels == 1 and ARGS.image_channels > 1 \
                        and blob.size >= at + old_weight_count + old_bias_count:
                    old_weight = torch.from_numpy(blob[at:at + old_weight_count].copy()).view(ARGS.hidden, old_cells)
                    new_weight = torch.zeros_like(model.image.weight)
                    new_weight[:, :old_cells].copy_(old_weight)
                    model.image.weight.data.copy_(new_weight)
                    model.image.bias.data.copy_(torch.from_numpy(blob[at + old_weight_count:at + old_weight_count + old_bias_count].copy())) 
                    print("continued image branch as front weights + zero rear/right channels")
                at += old_weight_count + old_bias_count
                print("image branch changed to", ARGS.image_size, "x", ARGS.image_size, "x", ARGS.image_channels, "channels")
            saved_texture = saved.get("texture") or {}
            # The texture block follows the image block; the offset was advanced above whether the
            # image weights were loaded or intentionally skipped.
            if saved_texture.get("width") == ARGS.texture_width and saved_texture.get("height") == ARGS.texture_height:
                for tensor in (model.texture.weight, model.texture.bias):
                    count = tensor.numel()
                    if blob.size < at + count:
                        break
                    tensor.data.copy_(torch.from_numpy(blob[at:at + count].copy()).view_as(tensor).to(tensor.device))
                    at += count
                print("continued with the 360° texture branch at", ARGS.texture_width, "x", ARGS.texture_height)
            base_steps = int(saved.get("meta", {}).get("steps", 0) or 0)
            print("continuing from", ARGS.init_from, "at step", base_steps,
                  "(v4 attention + residual)" if saved_v4 else "(upgrading v3 to attention + residual)")
        except Exception as error:  # a mismatched file should not stop a fresh run
            print("could not continue from", ARGS.init_from, "-", error)
    if ARGS.compile and device.type == "cuda":
        model = torch.compile(model)
    if world_size > 1:
        model = DDP(model, device_ids=[local_rank] if gpus else None)
    raw_model = model.module if hasattr(model, "module") else model
    if ARGS.freeze_text:
        for name, parameter in raw_model.named_parameters():
            if not (name.startswith("image.") or name.startswith("texture.")):
                parameter.requires_grad_(False)
        print("text trunk frozen; training the image and 360° texture branches only")
    # Split by original scene before augmentation: validation must never see a rotated or
    # mirrored copy of a scene the model trained on, or the score would be meaningless.
    if len(occ) >= 12 and ARGS.val_fraction > 0:
        val_size = min(max(4, int(round(len(occ) * ARGS.val_fraction))), max(1, len(occ) // 5), 512)
    else:
        val_size = 0
    split = np.random.default_rng(1234).permutation(len(occ))
    val_indices = split[:val_size]
    train_indices = split[val_size:]
    if main_process:
        print(f"train {len(train_indices):,} scenes · validation {len(val_indices):,} held-out scenes")
    loader = DataLoader(
        Scenes(occ, col, tokeniser, aug, train_indices, textures),
        batch_size=ARGS.batch,
        shuffle=True,
        drop_last=True,
        num_workers=ARGS.loader_workers,
        pin_memory=gpus > 0,
        persistent_workers=ARGS.loader_workers > 0,
        prefetch_factor=4 if ARGS.loader_workers > 0 else None,
    )
    val_loader = None
    if val_size:
        val_loader = DataLoader(
            Scenes(occ, col, tokeniser, 1, val_indices, textures),
            batch_size=max(1, min(ARGS.batch, val_size)),
            shuffle=False,
            drop_last=False,
            num_workers=0,
            pin_memory=gpus > 0,
        )
    optimiser = torch.optim.AdamW([parameter for parameter in model.parameters() if parameter.requires_grad], lr=ARGS.lr, weight_decay=1e-4)
    warmup_steps = max(0, int(ARGS.steps * min(0.5, max(0.0, ARGS.warmup))))

    def lr_scale(step_index: int) -> float:
        if warmup_steps and step_index < warmup_steps:
            return (step_index + 1) / warmup_steps
        span = max(1, ARGS.steps - warmup_steps)
        progress = min(1.0, max(0.0, (step_index - warmup_steps) / span))
        return 0.08 + 0.92 * 0.5 * (1.0 + math.cos(math.pi * progress))

    schedule = torch.optim.lr_scheduler.LambdaLR(optimiser, lr_lambda=lr_scale)
    use_amp = ARGS.amp != "off" and device.type == "cuda"
    amp_dtype = torch.bfloat16 if ARGS.amp == "bf16" else torch.float16
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp and ARGS.amp == "fp16")
    def bce_with_logits(logits, target):
        """Stable, weighted BCE without aten::log_sigmoid.

        PyTorch's built-in BCEWithLogitsLoss falls back to the CPU on DirectML and reports a
        warning for every step. The equivalent max/exp form stays on the GPU and is numerically
        stable because the exponent is always taken from a non-positive value.
        """
        positive = target > 0.5
        weight = torch.where(positive, torch.full_like(target, 4.0), torch.ones_like(target))
        stable = torch.clamp(-logits, min=0) + torch.log1p(torch.exp(-torch.abs(logits)))
        return (stable + (1.0 - target) * logits) * weight

    def head_loss(logits_full, cells, truth, colour_truth):
        logits = logits_full[:, :cells].float()
        pred = torch.sigmoid(logits)
        occ_loss = bce_with_logits(logits, truth).mean()
        inter = (pred * truth).sum(1)
        dice = (2 * inter + 1) / (pred.sum(1) + truth.sum(1) + 1)
        colour_pred = torch.sigmoid(logits_full[:, cells:].float())
        # Colours live on a coarser grid. Only occupied cells have a meaningful colour; the old
        # colour>0.02 mask also trained on empty cells (their colour is a filled-in scene average),
        # which washed every colour together. Max-pool the occupancy mask down to colour resolution.
        batch = truth.shape[0]
        side = round(cells ** (1.0 / 3.0))
        colour_side = round((colour_truth.shape[1] // 3) ** (1.0 / 3.0))
        ratio = max(1, side // colour_side)
        if truth.device.type == "privateuseone":
            # DirectML caps tensor ranks at four dimensions. The coarse occupancy mask is tiny
            # compared with the batch (a few thousand cells), so derive it on the CPU and move
            # the result back instead of asking the GPU to reshape a 7-D tensor.
            mask = truth.detach().cpu().view(
                batch, colour_side, ratio, colour_side, ratio, colour_side, ratio
            ).amax(dim=(2, 4, 6)).to(truth.device)
        else:
            mask = truth.view(batch, colour_side, ratio, colour_side, ratio, colour_side, ratio).amax(dim=(2, 4, 6))
        # Keep the colour heads at rank two as well: DirectML rejects the 5-D view used by the
        # original implementation. Flattening cells × RGB is equivalent and runs everywhere.
        mask = mask.reshape(batch, -1)
        mask_rgb = mask.unsqueeze(-1).expand(-1, -1, 3).reshape(batch, -1)
        colour_pred = colour_pred.reshape(batch, -1)
        colour_truth = colour_truth.reshape(batch, -1)
        colour_loss = (((colour_pred - colour_truth) ** 2) * mask_rgb).sum() / (mask_rgb.sum() + 1e-6)
        return occ_loss + 2.0 * (1 - dice).mean() + 3.0 * colour_loss

    @torch.no_grad()
    def evaluate() -> float:
        if val_loader is None:
            return float("nan")
        model.eval()
        total, seen = 0.0, 0
        for tokens, smooth_truth, smooth_col, block_truth, block_col, image, texture in val_loader:
            tokens = tokens.to(device, non_blocking=True)
            smooth_truth = smooth_truth.to(device, non_blocking=True)
            smooth_col = smooth_col.to(device, non_blocking=True)
            block_truth = block_truth.to(device, non_blocking=True)
            block_col = block_col.to(device, non_blocking=True)
            image = image.to(device, non_blocking=True)
            texture = texture.to(device, non_blocking=True)
            # Score the text-only path, the silhouette-only path and the full reference path.
            for with_image, with_texture in ((True, True), (True, False), (False, False)):
                image_mask = None if with_image else torch.zeros((tokens.shape[0], 1), device=device)
                texture_mask = None if with_texture else torch.zeros((tokens.shape[0], 1), device=device)
                with torch.autocast(device_type="cuda", dtype=amp_dtype, enabled=use_amp):
                    smooth_out, block_out = model(tokens, image, image_mask, texture, texture_mask)
                    smooth_loss = head_loss(smooth_out, occ_cells, smooth_truth, smooth_col)
                    block_loss = head_loss(block_out, BLOCK_GRID ** 3, block_truth, block_col)
                    loss = 0.5 * (smooth_loss + block_loss)
                total += float(loss.item()) * tokens.shape[0]
                seen += tokens.shape[0]
        model.train()
        return total / max(1, seen)

    def endless_batches(source):
        """A step budget may be larger than one pass over the corpus; keep reshuffling."""
        while True:
            for batch in source:
                yield batch

    rng = np.random.default_rng(7 + rank)
    if main_process:
        print(f"{sum(p.numel() for p in model.parameters()):,} parameters · {len(vocab):,} vocab · "
              f"{world_size}x{ARGS.batch}x{ARGS.accum} = {world_size * ARGS.batch * ARGS.accum} scenes/step")

    step, running, micro = 0, {}, 0
    best_state, best_val, best_step = None, float("inf"), 0
    ema_state = None
    ema_every = max(1, int(ARGS.ema_every))
    if ARGS.ema_decay > 0 and val_loader is not None:
        # Kept on the model's device: a per-step host transfer stalls a GPU run and buys nothing
        # on CPU, where the copy was already free.
        ema_state = {name: tensor.detach().clone() for name, tensor in raw_model.state_dict().items()}
        if main_process:
            print(f"EMA validation enabled (decay {ARGS.ema_decay:.4f}, every {ema_every} step{'s' if ema_every > 1 else ''})")
    if val_loader is not None:
        # Keep the starting model unless the held-out score actually improves. A short run can
        # otherwise replace a mature model with a slightly worse one merely because it trained.
        best_val = evaluate()
        best_step = 0
        best_state = {name: tensor.detach().cpu().clone() for name, tensor in raw_model.state_dict().items()}
        if main_process:
            print(f"baseline validation loss {best_val:.4f}; keeping it unless training improves")
    train_started = time.time()
    duty = min(1.0, max(0.05, float(ARGS.duty)))
    time_budget = ARGS.minutes * 60.0 if ARGS.minutes > 0 else 0.0
    time_floor = min(200, ARGS.steps)
    optimiser.zero_grad(set_to_none=True)
    for tokens, smooth_truth, smooth_col, block_truth, block_col, image, texture in endless_batches(loader):
        step_started = time.perf_counter()
        use_smooth = rng.random() < 0.8
        tokens = tokens.to(device, non_blocking=True)
        image = image.to(device, non_blocking=True)
        texture = texture.to(device, non_blocking=True)
        # Train all three inference conditions: text-only, silhouette-only and both. Older runs
        # always supplied a silhouette, so text-only prompts were a distribution the model never
        # saw; at inference the whole image branch is absent, not merely zero pixels.
        drop_text = torch.rand(tokens.shape[0], device=device) < min(0.8, max(0.0, ARGS.text_dropout))
        drop_image = torch.rand(tokens.shape[0], device=device) < min(0.8, max(0.0, ARGS.image_dropout))
        drop_image = drop_image & ~drop_text
        drop_texture = torch.rand(tokens.shape[0], device=device) < min(0.8, max(0.0, ARGS.texture_dropout))
        # A reference supplies the silhouette and texture together. Text-only batches therefore
        # must not see the 360° branch either; a texture is never available without the image.
        drop_texture = drop_texture | drop_image
        image_mask = None
        texture_mask = None
        if bool(drop_text.any()):
            tokens = tokens.clone()
            tokens[drop_text] = 0
        if bool(drop_image.any()):
            image_mask = (~drop_image).float().unsqueeze(-1)
        if bool(drop_texture.any()):
            texture_mask = (~drop_texture).float().unsqueeze(-1)
        with torch.autocast(device_type="cuda", dtype=amp_dtype, enabled=use_amp):
            head = "smooth" if use_smooth else "block"
            smooth_out, block_out = model(tokens, image, image_mask, texture, texture_mask, heads=head)
            if use_smooth:
                loss = head_loss(
                    smooth_out, occ_cells,
                    smooth_truth.to(device, non_blocking=True),
                    smooth_col.to(device, non_blocking=True),
                )
            else:
                loss = head_loss(
                    block_out, BLOCK_GRID ** 3,
                    block_truth.to(device, non_blocking=True),
                    block_col.to(device, non_blocking=True),
                )
            loss = loss / ARGS.accum
        scaler.scale(loss).backward()
        micro += 1
        if micro % ARGS.accum:
            continue
        if use_amp:
            scaler.unscale_(optimiser)
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        scaler.step(optimiser)
        scaler.update()
        optimiser.zero_grad(set_to_none=True)
        schedule.step()
        if ema_state is not None and step % ema_every == 0:
            # A rescaled decay makes updating every N steps equal to updating every step, at 1/N
            # of the memory traffic. The EMA is only a candidate checkpoint at the end, so this
            # loses nothing measurable.
            decay = ARGS.ema_decay ** ema_every
            with torch.no_grad():
                for name, parameter in raw_model.named_parameters():
                    ema = ema_state.get(name)
                    if ema is None:
                        continue
                    ema.mul_(decay).add_(parameter.detach(), alpha=1 - decay)
        step += 1
        key = "smooth" if use_smooth else "block"
        # Keep the running average as a tensor. Reading it every step would round-trip the GPU to
        # the host for a number that is only printed every hundred steps.
        value = loss.detach().float() * ARGS.accum
        running[key] = value if key not in running else running[key] * 0.95 + value * 0.05
        if step % 100 == 0 or step == ARGS.steps:
            elapsed = time.time() - train_started
            rate_value = step / max(elapsed, 1)
            losses = {name: float(tensor.item()) for name, tensor in running.items()}
            running = {name: torch.tensor(number, device=device) for name, number in losses.items()}
            if main_process:
                print(f"step {step:,}/{ARGS.steps:,} smooth {losses.get('smooth', float('nan')):.3f} "
                      f"block {losses.get('block', float('nan')):.3f} {rate_value:.1f} it/s "
                      f"({rate_value * ARGS.batch * ARGS.accum * world_size:,.0f} scenes/s)", flush=True)
                write_status(step, losses, rate_value)
        if time_budget and step >= time_floor and time.time() - train_started >= time_budget:
            # A fixed wall-clock pass is how a slow machine and a fast one both finish in a
            # predictable slice of the day. Whatever was learned is validated and exported below.
            if main_process:
                print(f"time budget reached at step {step:,}; exporting what was learned", flush=True)
            break
        if duty < 0.999:
            # Hold the configured share for the whole pass instead of sprinting and idling. The
            # sleep is proportional to this step's own compute time, so a slow step (validation,
            # first-step warm-up) is not amplified into a long stall.
            busy = time.perf_counter() - step_started
            time.sleep(max(0.0, busy * (1.0 / duty - 1.0)))
        if val_loader is not None and (step == ARGS.steps or (ARGS.eval_every > 0 and step % ARGS.eval_every == 0)):
            val_loss = evaluate()
            if val_loss < best_val:
                best_val = val_loss
                best_step = step
                best_state = {name: tensor.detach().cpu().clone() for name, tensor in raw_model.state_dict().items()}
            if main_process:
                print(f"  validation loss {val_loss:.4f} (best {best_val:.4f} at step {best_step:,})", flush=True)
        if step >= ARGS.steps:
            break

    # A pass cut short by the time budget may not have validated since its first step. Score the
    # final weights once so the export is chosen on evidence, not on whatever happened to be held.
    if val_loader is not None and step != best_step:
        final_val = evaluate()
        if final_val < best_val:
            best_val, best_step = final_val, step
            best_state = {name: tensor.detach().cpu().clone() for name, tensor in raw_model.state_dict().items()}
        if main_process:
            print(f"  final validation loss {final_val:.4f} (best {best_val:.4f} at step {best_step:,})", flush=True)

    # EMA is a second candidate, not an unconditional replacement. Evaluate it once at the end
    # and keep whichever held-out score is genuinely better.
    if ema_state is not None and val_loader is not None:
        backup = {name: tensor.detach().cpu().clone() for name, tensor in raw_model.state_dict().items()}
        try:
            raw_model.load_state_dict(ema_state)
            ema_val = evaluate()
            if ema_val < best_val:
                best_val = ema_val
                best_step = step
                best_state = ema_state
                if main_process:
                    print(f"EMA validation loss {ema_val:.4f}; selecting EMA weights")
        except Exception as error:
            if main_process:
                print("EMA validation failed; keeping the regular checkpoint:", error)
        finally:
            raw_model.load_state_dict(backup)
    if best_state is not None:
        raw_model.load_state_dict(best_state)
        if main_process:
            print(f"selected validation checkpoint from step {best_step:,} (loss {best_val:.4f})")
    # Record the step the exported weights came from, not merely how long the run lasted.
    exported_step = best_step if best_state is not None else step

    def flat(t):
        return t.detach().cpu().float().numpy().reshape(-1)

    # v5 layout: embedding, attention (weight+bias), first hidden layer, residual hidden layer,
    # then the two style heads, the image branch and the 360° texture branch. Keep this order
    # identical to the app's ownVoxelModel.forward.
    payload = np.concatenate([
        flat(raw_model.embedding.weight),
        flat(raw_model.attn.weight), flat(raw_model.attn.bias),
        flat(raw_model.fc1.weight), flat(raw_model.fc1.bias),
        flat(raw_model.fc2.weight), flat(raw_model.fc2.bias),
        flat(raw_model.smooth.weight), flat(raw_model.smooth.bias),
        flat(raw_model.block.weight), flat(raw_model.block.bias),
        flat(raw_model.image.weight), flat(raw_model.image.bias),
        flat(raw_model.texture.weight), flat(raw_model.texture.bias),
    ]).astype(np.float32)
    export = {
        "trained": True,
        "version": 5,
        "arch": "attn-residual",
        "image": {"size": ARGS.image_size, "channels": ARGS.image_channels},
        "texture": {"width": ARGS.texture_width, "height": ARGS.texture_height},
        "grid": ARGS.grid,
        "colourGrid": ARGS.grid // 2,
        "hidden": ARGS.hidden,
        "embed": ARGS.embed,
        "subwords": 512,
        "heads": [
            {"style": "smooth", "grid": ARGS.grid, "colourGrid": ARGS.grid // 2},
            {"style": "block", "grid": BLOCK_GRID, "colourGrid": BLOCK_COLOUR},
        ],
        "vocab": vocab,
        "weights": base64.b64encode(payload.tobytes()).decode("ascii"),
        "meta": {
            "steps": base_steps + exported_step,
            "scenes": int(len(texts)),
            "styles": "smooth 80% / block 20%",
            "image": f"front silhouette {ARGS.image_size}x{ARGS.image_size}",
            "texture": f"360 colour {ARGS.texture_width}x{ARGS.texture_height}",
            "valLoss": round(best_val, 4) if math.isfinite(best_val) else None,
            "bestStep": best_step,
            "textDropout": ARGS.text_dropout,
            "imageDropout": ARGS.image_dropout,
            "textureDropout": ARGS.texture_dropout,
            "emaDecay": ARGS.ema_decay,
            "source": "self-test" if ARGS.self_test else "local",
        },
    }
    if main_process:
        with open(ARGS.out, "w", encoding="utf-8") as handle:
            json.dump(export, handle)
        write_status(step, running, step / max(time.time() - train_started, 1), note="finished")
        print(f"wrote {ARGS.out} ({os.path.getsize(ARGS.out) / 1e6:.1f} MB) in {time.time() - started:.0f}s")
    if world_size > 1:
        dist.barrier()
        dist.destroy_process_group()
    print("the app installs this export automatically from Downloads, its imports folder or its trainer folder")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
