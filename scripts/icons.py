"""Draws the extension icons into ../icons and the README logo into ../assets.
Requires Pillow.

The mark: an eye made of two crossing arcs, a pupil, and a dot above and
below, in red on a transparent background.
"""

from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
RED = (255, 31, 69, 255)
SCALE = 8

# Geometry in a 600 x 600 design space.
UPPER = ((22, 368), (290, 20), (558, 372))   # quadratic bezier: start, control, end
LOWER = ((12, 235), (290, 598), (572, 250))
PUPIL = ((290, 308), 62)
DOTS = (((290, 77), 37), ((286, 535), 38))
STROKE = 27


def bezier(p0, c, p1, steps=120):
    pts = []
    for i in range(steps + 1):
        t = i / steps
        a, b, d = (1 - t) ** 2, 2 * (1 - t) * t, t * t
        pts.append((a * p0[0] + b * c[0] + d * p1[0], a * p0[1] + b * c[1] + d * p1[1]))
    return pts


def draw(size):
    s = size * SCALE
    k = s / 600
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # Small icons get thicker lines so the mark survives at 16 px.
    stroke = max(STROKE * k, 1.7 * SCALE) if size <= 32 else STROKE * k
    r = stroke / 2

    for curve in (UPPER, LOWER):
        pts = [(x * k, y * k) for x, y in bezier(*curve)]
        d.line(pts, fill=RED, width=round(stroke), joint="curve")
        for x, y in (pts[0], pts[-1]):
            d.ellipse((x - r, y - r, x + r, y + r), fill=RED)

    for (cx, cy), rad in (PUPIL, *DOTS):
        rad = max(rad * k, stroke * 0.9)
        d.ellipse((cx * k - rad, cy * k - rad, cx * k + rad, cy * k + rad), fill=RED)

    return img.resize((size, size), Image.LANCZOS)


def main():
    OUT.mkdir(exist_ok=True)
    for size in (16, 32, 48, 128):
        draw(size).save(OUT / f"{size}.png")
    # Larger copy for the README.
    logo = Path(__file__).resolve().parent.parent / "assets" / "logo.png"
    logo.parent.mkdir(exist_ok=True)
    draw(512).save(logo)


if __name__ == "__main__":
    main()
