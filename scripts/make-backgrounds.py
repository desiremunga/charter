#!/usr/bin/env python3
"""Generate the Charter add-on's background artwork.

The artwork is generated, not shipped as opaque binaries: every pixel comes
from a documented formula so the background can be regenerated, tweaked or
re-coloured without a design tool.

Three images are produced into service/public/assets/:

  hero.png     1920x1080  the main dashboard backdrop - a deep indigo
                           field with an aurora-like aurora sweep and a
                           faint hexagonal lattice
  panel.png     512x512   a tileable soft radial bloom, used behind cards
  seal.png      256x256   the product mark - a ring of chain links

Run:  python scripts/make-backgrounds.py
"""

import math
import os
import random

from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
# The artwork is written straight into the add-on's renderer folder, so the
# Mosaic add-on serves it from the `mosaic-addon://charter/assets/...`
# origin and the API serves the same bytes from its own root. One copy, two
# consumers.
OUT = os.path.normpath(
    os.path.join(HERE, "..", "addon", "mosaic-addon", "charter", "renderer", "assets")
)

# The palette. These are the same hues the CSS uses, so the generated art and
# the stylesheet read as one design rather than two.
INDIGO = (26, 18, 66)
VIOLET = (124, 58, 237)
MAGENTA = (217, 70, 239)
CYAN = (34, 211, 238)
AMBER = (251, 191, 36)
GREEN = (52, 211, 153)
ROSE = (244, 63, 94)


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def hex_to_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def add_glow(base, cx, cy, radius, color, strength=1.0):
    """Additively blend a soft radial glow onto `base` (an RGB image)."""
    w, h = base.size
    # Build the glow on a small canvas and upscale - far faster and the
    # blur is smoother than computing it per-pixel at full size.
    small_w, small_h = max(2, w // 8), max(2, h // 8)
    glow = Image.new("RGB", (small_w, small_h), (0, 0, 0))
    px = glow.load()
    scx, scy = cx / 8.0, cy / 8.0
    r = radius / 8.0
    for y in range(small_h):
        for x in range(small_w):
            d = math.hypot(x - scx, y - scy)
            if d >= r:
                continue
            t = 1.0 - (d / r)
            t = t * t * (3 - 2 * t)  # smoothstep
            v = t * strength
            px[x, y] = (int(color[0] * v), int(color[1] * v), int(color[2] * v))
    glow = glow.resize((w, h), Image.Resampling.LANCZOS).filter(ImageFilter.GaussianBlur(radius / 6))
    return _screen(base, glow)


def _screen(a, b):
    """Screen blend - the right operator for light over dark."""
    ap, bp = a.load(), b.load()
    w, h = a.size
    out = Image.new("RGB", (w, h))
    op = out.load()
    for y in range(h):
        for x in range(w):
            ar, ag, ab = ap[x, y]
            br, bg, bb = bp[x, y]
            op[x, y] = (
                255 - (255 - ar) * (255 - br) // 255,
                255 - (255 - ag) * (255 - bg) // 255,
                255 - (255 - ab) * (255 - bb) // 255,
            )
    return out


def make_hero(path, w=1920, h=1080):
    random.seed(20261214)

    # 1. The base field: a vertical gradient from near-black indigo to a
    #    deep violet at the bottom.
    base = Image.new("RGB", (w, h))
    px = base.load()
    top, bottom = hex_to_rgb("#0b0a1f"), hex_to_rgb("#1a1246")
    for y in range(h):
        t = (y / h) ** 1.35
        row = lerp(top, bottom, t)
        for x in range(w):
            px[x, y] = row

    # 2. The aurora sweep: several wide, soft bands of colour drifting
    #    diagonally, the way a real aurora curves.
    for band in range(5):
        colour = [VIOLET, MAGENTA, CYAN, AMBER, GREEN][band]
        cx = w * (0.12 + 0.19 * band) + random.uniform(-60, 60)
        cy = h * (0.18 + 0.14 * band) + random.uniform(-40, 40)
        radius = w * random.uniform(0.34, 0.5)
        base = add_glow(base, cx, cy, radius, colour, strength=0.5)

    # 3. A cooler counter-light from the lower right keeps the composition
    #    from reading as a single diagonal.
    base = add_glow(base, w * 0.86, h * 0.86, w * 0.42, CYAN, strength=0.30)
    base = add_glow(base, w * 0.10, h * 0.92, w * 0.34, MAGENTA, strength=0.24)

    # 4. The hexagonal lattice - the "charter" motif: linked rings. Drawn on
    #    its own layer, blurred slightly, then screened back in.
    lattice = Image.new("RGB", (w, h), (0, 0, 0))
    ld = ImageDraw.Draw(lattice)
    r = 46
    dx = r * 1.5
    dy = r * math.sqrt(3)
    row_i = 0
    y = -dy
    while y < h + dy:
        x = -dx + (dx if row_i % 2 else 0)
        while x < w + dx:
            hex_pts = [
                (x + r * math.cos(math.radians(60 * k)),
                 y + r * math.sin(math.radians(60 * k)))
                for k in range(6)
            ]
            ld.polygon(hex_pts, outline=(46, 40, 96))
            x += dx * 2
        y += dy
        row_i += 1
    lattice = lattice.filter(ImageFilter.GaussianBlur(0.6))
    base = _screen(base, lattice)

    # 5. A fine grain, so the gradient does not band on a wide display.
    noise = Image.new("L", (w // 2, h // 2))
    npx = noise.load()
    for y in range(h // 2):
        for x in range(w // 2):
            npx[x, y] = random.randint(0, 255)
    noise = noise.resize((w, h), Image.Resampling.BILINEAR)
    base = Image.blend(base, Image.merge("RGB", (noise, noise, noise)), 0.022)

    save(base, path)
    return path


def make_panel(path, size=512):
    """A soft, tileable bloom used behind the cards."""
    img = Image.new("RGB", (size, size), (0, 0, 0))
    px = img.load()
    c = size / 2.0
    for y in range(size):
        for x in range(size):
            d = math.hypot(x - c, y - c) / c
            t = max(0.0, 1.0 - d)
            t = t ** 2.2
            px[x, y] = (
                int(VIOLET[0] * t * 0.55 + CYAN[0] * t * 0.18),
                int(VIOLET[1] * t * 0.55 + CYAN[1] * t * 0.18),
                int(VIOLET[2] * t * 0.55 + CYAN[2] * t * 0.18),
            )
    img = img.filter(ImageFilter.GaussianBlur(size / 14))
    save(img, path)
    return path


def make_seal(path, size=256):
    """The product mark: a ring of interlocking links."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx = cy = size / 2

    # Outer ring.
    d.ellipse([cx - 108, cy - 108, cx + 108, cy + 108],
              outline=VIOLET + (235,), width=7)

    # Six links around the ring - each link is two rounded rectangles
    # overlapping, so it reads as a chain rather than a circle.
    for i in range(6):
        a = math.radians(i * 60 - 90)
        lx = cx + math.cos(a) * 62
        ly = cy + math.sin(a) * 62
        colour = lerp(CYAN, MAGENTA, i / 5.0)
        d.ellipse([lx - 26, ly - 20, lx + 26, ly + 20],
                  outline=colour + (255,), width=9)

    # The centre: a keyhole-ish disc - the "receipt".
    d.ellipse([cx - 26, cy - 26, cx + 26, cy + 26], fill=AMBER + (240,))

    img = img.filter(ImageFilter.GaussianBlur(0.4))
    save(img, path)
    return path


def save(img, path):
    """Write an image as both PNG and WebP.

    PNG is the reference format, but a 1920x1080 aurora backdrop is 1.6 MB
    as PNG and ~60 KB as WebP. The renderer asks for the WebP first and
    falls back to the PNG, so the add-on stays small without losing the
    fallback for any renderer that cannot do WebP.
    """
    stem, _ = os.path.splitext(path)
    png = stem + ".png"
    webp = stem + ".webp"
    img.save(png, "PNG", optimize=True)
    img.save(webp, "WEBP", quality=92, method=6)
    return png, webp


def main():
    os.makedirs(OUT, exist_ok=True)
    made = [
        make_hero(os.path.join(OUT, "hero.png")),
        make_panel(os.path.join(OUT, "panel.png")),
        make_seal(os.path.join(OUT, "seal.png")),
    ]
    for p in made:
        print(f"wrote {p} ({os.path.getsize(p)} bytes)")


if __name__ == "__main__":
    main()
