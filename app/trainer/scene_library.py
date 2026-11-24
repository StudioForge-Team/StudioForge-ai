"""Shared 3D scene-library I/O.

The library is the trainer's npz cache. One row is one item:

    occ     occupancy, packed bits (or legacy bool/uint8)
    col     colour grid, float16 (or legacy float32)
    texts   the item's description / caption
    ids     source object id; text:<caption> when the pack has no id
    views   four rendered angles, uint8 RGB, black background
    shape   occupancy grid shape
    packed  marks the packed-bit layout

The views are real reference renders of the same voxel model: front (+Z), right (+X),
back (-Z) and left (-X), in the cropped, centred frame the app uses for uploaded
references. They are stored so every library item has a reference image and several
angles for automated testing, not only a caption and a volume.

Cache rows are streamed, never decoded as a whole corpus. That is what lets the
library keep growing without the importer or the trainer needing the entire corpus
in RAM.
"""
from __future__ import annotations

import os
import zipfile

import numpy as np
from numpy.lib import format as npyf

ANGLES = 4
VIEW_SIZE = 32
BACKGROUND = 0


def _npy_header(handle) -> tuple[tuple[int, ...], np.dtype]:
    version = npyf.read_magic(handle)
    if version == (1, 0):
        shape, fortran, dtype = npyf.read_array_header_1_0(handle)
    elif version in ((2, 0), (3, 0)):
        shape, fortran, dtype = npyf.read_array_header_2_0(handle)
    else:
        raise ValueError(f"unsupported npy version {version}")
    if fortran:
        raise ValueError("the scene cache is not in row-major order")
    return tuple(int(part) for part in shape), np.dtype(dtype)


def _column_header(archive: zipfile.ZipFile, name: str) -> tuple[tuple[int, ...], np.dtype]:
    with archive.open(name + ".npy") as handle:
        return _npy_header(handle)


def cache_summary(path: str) -> dict | None:
    """Read captions, ids and layout without loading occupancy, colours or views."""
    if not os.path.exists(path):
        return None
    with np.load(path, allow_pickle=False) as saved:
        files = set(saved.files)
        if "texts" not in files:
            raise ValueError("the scene cache has no captions")
        texts = [str(text) for text in saved["texts"]]
        ids = [str(value) for value in saved["ids"]] if "ids" in files else []
        packed = bool(np.asarray(saved["packed"]).ravel()[0]) if "packed" in files else False
        shape = tuple(int(part) for part in np.asarray(saved["shape"]).ravel()) if "shape" in files else None
    with zipfile.ZipFile(path) as archive:
        names = set(archive.namelist())
        occ_shape, occ_dtype = _column_header(archive, "occ")
        colour_shape, colour_dtype = _column_header(archive, "col")
        views_shape, views_dtype = _column_header(archive, "views") if "views.npy" in names else (None, None)
    if shape is None:
        if packed:
            raise ValueError("a packed scene cache must carry its grid shape")
        shape = occ_shape
    if len(texts) != shape[0]:
        raise ValueError(f"texts {len(texts)} and occupancy rows {shape[0]} differ")
    if ids and len(ids) != shape[0]:
        raise ValueError(f"ids {len(ids)} and occupancy rows {shape[0]} differ")
    return {
        "count": int(shape[0]),
        "grid_shape": tuple(int(part) for part in shape[1:]),
        "colour_shape": tuple(int(part) for part in colour_shape[1:]),
        "packed": packed,
        "occ_dtype": occ_dtype,
        "colour_dtype": colour_dtype,
        "texts": texts,
        "ids": ids,
        "has_views": views_shape is not None,
        "view_shape": tuple(int(part) for part in views_shape) if views_shape else None,
    }


def item_identities(summary: dict) -> list[str]:
    """Stable identity per row. An id wins; older rows fall back to their caption."""
    texts = summary["texts"]
    ids = summary["ids"]
    return [ids[index] if index < len(ids) and ids[index] else "text:" + texts[index] for index in range(len(texts))]


def _rows(path: str, name: str):
    with zipfile.ZipFile(path) as archive, archive.open(name + ".npy") as handle:
        shape, dtype = _npy_header(handle)
        row_shape = shape[1:]
        row_bytes = int(np.prod(row_shape)) * dtype.itemsize
        for _ in range(shape[0]):
            data = handle.read(row_bytes)
            if len(data) != row_bytes:
                raise ValueError(f"{name}.npy ended after a partial row")
            yield data, row_shape, dtype


def iter_occupancy(path: str, skip: int = 0, take: int | None = None, packed: bool | None = None):
    """Yield canonical packed occupancy bytes, one scene per item."""
    summary = None if packed is not None else cache_summary(path)
    packed = bool(packed if packed is not None else summary["packed"])
    end = None if take is None else skip + take
    for index, (data, row_shape, dtype) in enumerate(_rows(path, "occ")):
        if index < skip:
            continue
        if end is not None and index >= end:
            break
        if packed and dtype == np.uint8:
            yield data
            continue
        row = np.frombuffer(data, dtype=dtype).reshape(row_shape)
        yield np.packbits(row.reshape(-1).astype(np.uint8)).tobytes()


def iter_colours(path: str, skip: int = 0, take: int | None = None):
    """Yield float16 colour rows, one scene per item."""
    end = None if take is None else skip + take
    for index, (data, row_shape, dtype) in enumerate(_rows(path, "col")):
        if index < skip:
            continue
        if end is not None and index >= end:
            break
        if dtype == np.float16:
            yield data
            continue
        row = np.frombuffer(data, dtype=dtype).reshape(row_shape)
        yield row.astype(np.float16).tobytes()


def iter_views(path: str, skip: int = 0, take: int | None = None):
    """Yield already-rendered view rows as bytes (4, size, size, 3) uint8."""
    end = None if take is None else skip + take
    for index, (data, _shape, _dtype) in enumerate(_rows(path, "views")):
        if index < skip:
            continue
        if end is not None and index >= end:
            break
        yield data


def _upsample_colour(colour: np.ndarray, grid: int) -> np.ndarray:
    colour = np.asarray(colour, dtype=np.float32)
    if colour.ndim == 4 and colour.shape[-1] == 3:
        pass
    elif colour.ndim == 2 and colour.shape[1] == 3:
        # A flat (n, 3) palette: paint every voxel with its row colour.
        colour = colour.reshape(grid, grid, grid, 3)
    else:
        raise ValueError(f"unexpected colour shape {colour.shape}")
    if colour.shape[0] != grid:
        if grid % colour.shape[0]:
            raise ValueError(f"colour grid {colour.shape[0]} does not divide {grid}")
        repeat = grid // colour.shape[0]
        colour = np.repeat(np.repeat(np.repeat(colour, repeat, axis=0), repeat, axis=1), repeat, axis=2)
    return np.clip(colour, 0.0, 1.0)


def render_views(occupancy, colour, size: int = VIEW_SIZE) -> np.ndarray:
    """Render front/right/back/left RGB views from a voxel model.

    The camera conventions match trainer/train_anywhere.silhouette and the app's
    upload conditioning: front looks down +Z, right down +X, back down -Z, left
    down -X. Rows are top-down, so image row 0 is the object's highest voxel.
    """
    occ = np.asarray(occupancy).astype(bool)
    if occ.ndim != 3 or len(set(occ.shape)) != 1:
        raise ValueError(f"occupancy must be a cube, got {occ.shape}")
    grid = occ.shape[0]
    rgb = _upsample_colour(colour, grid)
    axis = np.arange(grid)
    out = np.zeros((ANGLES, size, size, 3), dtype=np.uint8)

    # Front/back collapse Z; right/left collapse X. A max index is the visible surface.
    depth_z_max = np.where(occ, axis[None, None, :], -1).max(axis=2)          # (x, y)
    depth_z_min = np.where(occ, axis[None, None, :], grid).min(axis=2)        # (x, y)
    depth_x_max = np.where(occ, axis[:, None, None], -1).max(axis=0)          # (y, z)
    depth_x_min = np.where(occ, axis[:, None, None], grid).min(axis=0)        # (y, z)

    rows = (np.arange(size) * grid // size).astype(np.int32)
    columns = (np.arange(size) * grid // size).astype(np.int32)

    def place(frame: np.ndarray) -> np.ndarray:
        return frame[np.ix_(rows, columns)]

    front = np.zeros((grid, grid, 3), dtype=np.float32)
    back = np.zeros((grid, grid, 3), dtype=np.float32)
    right = np.zeros((grid, grid, 3), dtype=np.float32)
    left = np.zeros((grid, grid, 3), dtype=np.float32)
    for y in range(grid):
        for x in range(grid):
            z = int(depth_z_max[x, y])
            if z >= 0:
                front[grid - 1 - y, x] = rgb[x, y, z]
            z = int(depth_z_min[x, y])
            if z < grid:
                # The trainer's rear silhouette is the front projection of a depth-reversed
                # volume: the screen X axis is unchanged. Keep that convention here.
                back[grid - 1 - y, x] = rgb[x, y, z]
    for y in range(grid):
        for z in range(grid):
            x = int(depth_x_max[y, z])
            if x >= 0:
                right[grid - 1 - y, z] = rgb[x, y, z]
            x = int(depth_x_min[y, z])
            if x < grid:
                left[grid - 1 - y, grid - 1 - z] = rgb[x, y, z]

    for angle, frame in enumerate((front, right, back, left)):
        out[angle] = np.clip(place(frame) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    return out


def view_masks(views) -> np.ndarray:
    """Boolean foreground masks for (…, angles, size, size, 3) uint8 views."""
    views = np.asarray(views)
    return views[..., :3].max(axis=-1) > 8


def conditioning_from_views(views, size: int = VIEW_SIZE) -> np.ndarray:
    """The three-channel silhouette input the trained image branch expects.

    Channel order is front, right, rear — exactly `image_input` and the app's
    uploaded-reference conditioning. Returns (3, size, size) float32.
    """
    views = np.asarray(views)
    if views.shape[0] < 3:
        raise ValueError("three views are required for image conditioning")
    masks = view_masks(views[:3]).astype(np.float32)
    # The trained image branch's right channel is (Z, Y) with the depth row reversed;
    # rotate the rendered right view into that layout. Front and rear already match.
    masks[1] = masks[1].T[::-1]
    if masks.shape[-1] != size or masks.shape[-2] != size:
        rows = (np.arange(size) * masks.shape[-2] // size).astype(np.int32)
        columns = (np.arange(size) * masks.shape[-1] // size).astype(np.int32)
        masks = masks[:, rows][:, :, columns]
    return masks


class CacheWriter:
    """Write an npz cache entry-by-entry so a corpus never has to exist in RAM."""

    def __init__(self, path: str):
        self.path = path
        self.archive = zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, allowZip64=True)

    def rows(self, name: str, shape: tuple[int, ...], descr: str, values) -> None:
        with self.archive.open(name + ".npy", "w", force_zip64=True) as handle:
            npyf.write_array_header_1_0(handle, {
                "descr": descr,
                "fortran_order": False,
                "shape": tuple(int(part) for part in shape),
            })
            written = 0
            for row in values:
                handle.write(row)
                written += 1
            if written != int(shape[0]):
                raise ValueError(f"{name}: wrote {written} rows, expected {shape[0]}")

    def array(self, name: str, values) -> None:
        with self.archive.open(name + ".npy", "w", force_zip64=True) as handle:
            npyf.write_array(handle, np.asarray(values))

    def close(self) -> None:
        self.archive.close()

    def __enter__(self) -> "CacheWriter":
        return self

    def __exit__(self, exc_type, exc, traceback) -> None:
        self.close()
