"""Generate MV3 extension icons and package `chrome-extension/` into a distributable zip."""

from __future__ import annotations

import struct
import zipfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXT_DIR = ROOT / "chrome-extension"
ICONS_DIR = EXT_DIR / "icons"
DIST_ZIP = ROOT / "dist" / "live-interpreter-chrome-extension.zip"


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def render_icon_png(size: int) -> bytes:
    """Render a crisp rounded badge icon with teal/amber interpreter waveforms."""
    rows = bytearray()
    cx = (size - 1) / 2.0
    cy = (size - 1) / 2.0
    radius = size * 0.44
    corner = size * 0.22

    bg = (11, 19, 32, 255)
    border = (42, 58, 92, 255)
    teal = (45, 212, 191, 255)
    amber = (242, 165, 65, 255)
    transparent = (0, 0, 0, 0)

    for y in range(size):
        rows.append(0)  # PNG filter type 0
        for x in range(size):
            # Rounded rectangle SDF approximation
            dx = max(abs(x - cx) - (radius - corner), 0.0)
            dy = max(abs(y - cy) - (radius - corner), 0.0)
            dist = (dx * dx + dy * dy) ** 0.5 - corner

            if dist > 0.7:
                px = transparent
            elif dist > -1.0:
                px = border
            else:
                nx = x / size
                ny = y / size
                # Dual bridge wave bars: teal left (DE->EN), amber right (EN->DE)
                left_bar = 0.22 <= nx <= 0.36 and 0.28 <= ny <= 0.72
                mid_bar_l = 0.40 <= nx <= 0.48 and 0.36 <= ny <= 0.64
                mid_bar_r = 0.52 <= nx <= 0.60 and 0.36 <= ny <= 0.64
                right_bar = 0.64 <= nx <= 0.78 and 0.28 <= ny <= 0.72
                if left_bar or mid_bar_l:
                    px = teal
                elif mid_bar_r or right_bar:
                    px = amber
                else:
                    px = bg
            rows.extend(px)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(rows), level=9)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )


def build_extension_bundle() -> Path:
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    for sz in (16, 48, 128):
        (ICONS_DIR / f"icon{sz}.png").write_bytes(render_icon_png(sz))

    DIST_ZIP.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(DIST_ZIP, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(EXT_DIR.rglob("*")):
            if path.is_file() and path.name != ".DS_Store":
                zf.write(path, path.relative_to(EXT_DIR))
    return DIST_ZIP


if __name__ == "__main__":
    out = build_extension_bundle()
    print(f"Built extension bundle: {out} ({out.stat().st_size} bytes)")
