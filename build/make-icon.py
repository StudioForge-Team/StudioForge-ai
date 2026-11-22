"""Generate the StudioForge AI icon: a rounded blue tile with a stylised 'SF' mark.

Writes build/icon.png (512px) and build/icon.ico (multi-size). Standard library only.
"""
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).parent
BG = (17, 20, 27)
TILE_A = (79, 140, 255)
TILE_B = (123, 92, 255)
FG = (255, 255, 255)


def in_rounded_rect(x, y, size, r):
    cx = min(max(x, r), size - 1 - r)
    cy = min(max(y, r), size - 1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def in_rect(x, y, x0, y0, x1, y1):
    return x0 <= x < x1 and y0 <= y < y1


def pixel(x, y, s):
    """Return RGBA for pixel (x,y) on an s x s canvas."""
    if not in_rounded_rect(x, y, s, int(s * 0.22)):
        return (0, 0, 0, 0)
    # diagonal gradient tile
    t = (x + y) / (2 * s)
    color = tuple(int(TILE_A[i] + (TILE_B[i] - TILE_A[i]) * t) for i in range(3))
    u, v = x / s, y / s
    # Stylised "S": top bar, left upper stem, middle bar, right lower stem, bottom bar
    stroke = 0.105
    if (
        in_rect(u, v, 0.26, 0.22, 0.74, 0.22 + stroke)
        or in_rect(u, v, 0.26, 0.22, 0.26 + stroke, 0.48)
        or in_rect(u, v, 0.26, 0.48, 0.74, 0.48 + stroke)
        or in_rect(u, v, 0.74 - stroke, 0.48, 0.74, 0.78)
        or in_rect(u, v, 0.26, 0.78 - stroke, 0.74, 0.78)
    ):
        return (*FG, 255)
    return (*color, 255)


def make_png(s):
    rows = []
    for y in range(s):
        row = bytearray([0])  # filter type 0
        for x in range(s):
            row.extend(pixel(x, y, s))
        rows.append(bytes(row))
    raw = b"".join(rows)

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", s, s, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def make_ico(sizes):
    pngs = [(s, make_png(s)) for s in sizes]
    header = struct.pack("<HHH", 0, 1, len(pngs))
    offset = 6 + 16 * len(pngs)
    entries = b""
    body = b""
    for s, data in pngs:
        w = 0 if s >= 256 else s
        entries += struct.pack("<BBBBHHII", w, w, 0, 0, 1, 32, len(data), offset)
        body += data
        offset += len(data)
    return header + entries + body


if __name__ == "__main__":
    (OUT / "icon.png").write_bytes(make_png(512))
    (OUT / "icon.ico").write_bytes(make_ico([16, 32, 48, 64, 128, 256]))
    print("wrote build/icon.png and build/icon.ico")
