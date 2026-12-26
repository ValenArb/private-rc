#!/usr/bin/env python3
"""Draws the app icons into public/icons. Standard library only: python3 scripts/icons.py"""
import math
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "public" / "icons"
TOP, BOTTOM, MARK, DOT = (18, 134, 117), (6, 74, 66), (244, 250, 248), (255, 200, 87)


def png(path, size, pixels):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    raw = b"".join(b"\0" + pixels[y * size * 4:(y + 1) * size * 4] for y in range(size))
    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def rounded_box(x, y, radius):
    qx, qy = abs(x - 0.5) - 0.5 + radius, abs(y - 0.5) - 0.5 + radius
    return math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - radius


def mark(x, y):
    """Signed distances of the key-shaped P: ring plus stem, and the dot inside."""
    ring = abs(math.hypot(x - 0.55, y - 0.42) - 0.18) - 0.042
    stem = math.hypot(x - 0.37, y - min(max(y, 0.42), 0.77)) - 0.042
    return min(ring, stem), math.hypot(x - 0.55, y - 0.42) - 0.062


def draw(name, size, radius, scale=1.0, mono=False):
    pixels = bytearray(size * size * 4)
    cover = lambda distance: min(max(0.5 - distance * size, 0), 1)
    for j in range(size):
        y = (j + 0.5) / size
        for i in range(size):
            x = (i + 0.5) / size
            shape, dot = (d * scale for d in mark((x - 0.5) / scale + 0.5, (y - 0.5) / scale + 0.5))
            a, b = cover(shape), cover(dot)
            if mono:
                rgb, alpha = (255, 255, 255), max(a, b)
            else:
                rgb = [t + (u - t) * y for t, u in zip(TOP, BOTTOM)]
                rgb = [c + (m - c) * a for c, m in zip(rgb, MARK)]
                rgb = [c + (m - c) * b for c, m in zip(rgb, DOT)]
                alpha = cover(rounded_box(x, y, radius)) if radius else 1
            k = (j * size + i) * 4
            pixels[k:k + 4] = bytes([*(round(c) for c in rgb), round(alpha * 255)])
    png(OUT / name, size, bytes(pixels))


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    draw("icon-192.png", 192, 0.23)
    draw("icon-512.png", 512, 0.23)
    draw("maskable-512.png", 512, 0, 0.8)
    draw("apple-touch-icon.png", 180, 0)
    draw("badge-96.png", 96, 0, 1.4, mono=True)
