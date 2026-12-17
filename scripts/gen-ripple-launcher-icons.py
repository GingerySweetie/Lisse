#!/usr/bin/env python3
"""Build Ripple launcher bitmaps from the round artboard.

The source already includes the fog-blue field and its own margin. Legacy
icons keep that framing. Adaptive foregrounds are placed on the 108dp canvas
so the outer ring sits just inside the 72dp circular mask, without a second
generic safe-zone shrink on top of the artboard's margin.
"""
from __future__ import annotations

import os
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src/assets/ripple/icon-source.png"
RES = ROOT / "native-android-overlay/app/src/main/res"

# Outer ink diameter as a fraction of the 108dp foreground.
# The circular mask shows the center 72dp. 68/108 keeps the whole outer
# stroke inside that circle (including the mdpi bitmap), without also
# applying the artboard's own margin as a second shrink.
ADAPTIVE_INK_FRAC = 68 / 108

LEGACY = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}
FOREGROUND = {
    "mipmap-mdpi": 108,
    "mipmap-hdpi": 162,
    "mipmap-xhdpi": 216,
    "mipmap-xxhdpi": 324,
    "mipmap-xxxhdpi": 432,
}


def ink_metrics(src: Image.Image):
    arr = np.array(src.convert("RGBA"))
    bg = arr[4, 4, :3].astype(int)
    diff = np.abs(arr[:, :, :3].astype(int) - bg).sum(2)
    ys, xs = np.where(diff > 18)
    diameter = max(int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1))
    center = ((xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2)
    return bg, diameter, center


def compose_foreground(src: Image.Image, size: int, bg, diameter: int, center) -> Image.Image:
    target = size * ADAPTIVE_INK_FRAC
    scale = target / diameter
    resized = src.resize(
        (max(1, int(round(src.width * scale))), max(1, int(round(src.height * scale)))),
        Image.Resampling.LANCZOS,
    )
    canvas = Image.new("RGBA", (size, size), (*bg.tolist(), 255))
    paste = (
        int(round(size / 2 - center[0] * scale)),
        int(round(size / 2 - center[1] * scale)),
    )
    canvas.paste(resized, paste, resized)
    return canvas


def main() -> None:
    src = Image.open(SRC).convert("RGBA")
    bg, diameter, center = ink_metrics(src)
    for folder, size in LEGACY.items():
        out = RES / folder
        out.mkdir(parents=True, exist_ok=True)
        icon = src.resize((size, size), Image.Resampling.LANCZOS)
        icon.save(out / "ic_launcher_ripple.png", optimize=True)
        icon.save(out / "ic_launcher_ripple_round.png", optimize=True)
    for folder, size in FOREGROUND.items():
        out = RES / folder
        out.mkdir(parents=True, exist_ok=True)
        compose_foreground(src, size, bg, diameter, center).save(
            out / "ic_launcher_ripple_foreground.png",
            optimize=True,
        )
    web = src.resize((192, 192), Image.Resampling.LANCZOS)
    web.save(ROOT / "src/assets/ripple/icon-round.png", optimize=True)
    print(f"bg #{bg[0]:02x}{bg[1]:02x}{bg[2]:02x} ink {diameter}px")


if __name__ == "__main__":
    main()
