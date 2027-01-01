#!/usr/bin/env python3
"""Draw Crosscurrent's installer artwork and Linux icon sizes, the same set of files
Cascade ships (shared/assets in Cascade-Project), in the Cha0s Calm palette.

  python3 scripts/gen-installer-art.py

Needs Pillow (pip install pillow). Writes into assets/:

  dmg-background.png, dmg-background@2x.png  Mac DMG window (build.dmg)
  installer-sidebar.bmp                      NSIS welcome/finish page, 164x314
  installer-header.bmp                       NSIS page header, 150x57
  linux-icons/<n>x<n>.png                    hicolor sizes from assets/icon.png

The mark (shield and two broadcast arcs) is the one on the site's
Crosscurrent page (public/images/projects/stream.svg in Cha0sWeb), redrawn here
because Pillow cannot read SVG. Everything is drawn at 4x and scaled down so
the curves stay smooth.

Why linux-icons: given only the 1024px icon.png, electron-builder installs it
into hicolor/0x0, a folder no icon theme reads, so the menu entry has no icon.
Cascade hit this first; one file per size fixes it.
"""
import math
import os
import random

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
OUT = os.path.join(ROOT, 'assets')
SS = 4  # supersampling

# Cha0s Calm, as the site's Crosscurrent page uses it.
INK = (0x15, 0x12, 0x1F)
NIGHT = (0x07, 0x0A, 0x1A)
SHIELD = (0xE3, 0xDD, 0xFA)
LAVENDER = (0xB9, 0xA9, 0xF2)
TEAL = (0x86, 0xD3, 0xC3)
MIST = (0xEC, 0xE8, 0xFB)

# Must match package.json build.dmg (window and contents).
DMG = dict(width=660, height=400, icon_y=190, app_x=180, link_x=480)
LINUX_SIZES = [16, 24, 32, 48, 64, 128, 256, 512]


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient(w, h, stops):
    """Vertical gradient from [(fraction, rgb), ...]."""
    img = Image.new('RGB', (w, h))
    px = img.load()
    for y in range(h):
        f = y / max(1, h - 1)
        for i in range(len(stops) - 1):
            (f0, c0), (f1, c1) = stops[i], stops[i + 1]
            if f0 <= f <= f1:
                c = lerp(c0, c1, (f - f0) / (f1 - f0 or 1))
                break
        else:
            c = stops[-1][1]
        for x in range(w):
            px[x, y] = c
    return img


def stars(img, count, max_y_frac, seed, scale):
    rnd = random.Random(seed)
    w, h = img.size
    layer = Image.new('RGBA', img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for _ in range(count):
        x = rnd.random() * w
        yf = (rnd.random() ** 1.4) * max_y_frac
        r = (0.35 + (rnd.random() ** 3) * 1.3) * scale
        a = (0.35 + rnd.random() * 0.65) * (1 - (yf / max_y_frac) ** 2)
        y = yf * h
        d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 255, 255, int(255 * a)))
    img.paste(layer, (0, 0), layer)


def cubic(p0, p1, p2, p3, n=24):
    pts = []
    for i in range(1, n + 1):
        t = i / n
        u = 1 - t
        pts.append((u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0],
                    u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1]))
    return pts


def draw_mark(size, background=True):
    """The Crosscurrent mark on a 64-unit grid, as an RGBA image `size` px square."""
    k = size * SS / 64
    img = Image.new('RGBA', (size * SS, size * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if background:
        d.rounded_rectangle([0, 0, size * SS - 1, size * SS - 1], radius=15 * k, fill=INK + (255,))

    # Shield: stream.svg's path in a 24 grid, translate(12.40 21.52) scale(0.8).
    pts = [(12, 2), (3, 7), (3, 13)]
    pts += cubic((3, 13), (3, 18.25), (6.75, 23.15), (12, 24.25))
    pts += cubic((12, 24.25), (17.25, 23.15), (21, 18.25), (21, 13))
    pts += [(21, 7)]
    shield = [((12.40 + 0.8 * x) * k, (21.52 + 0.8 * y) * k) for x, y in pts]
    d.polygon(shield, fill=SHIELD + (255,))

    # Arcs: "M34 20.5 A15 15 0 0 1 34 43.5" and "M42 13 A25 25 0 0 1 42 51".
    for (x0, y0, y1, r, color) in [(34, 20.5, 43.5, 15, LAVENDER), (42, 13, 51, 25, TEAL)]:
        half = (y1 - y0) / 2
        cx, cy = x0 - math.sqrt(r * r - half * half), (y0 + y1) / 2
        ang = math.degrees(math.atan2(half, x0 - cx))
        w = 5.5 * k
        R = r * k + w / 2
        d.arc([cx * k - R, cy * k - R, cx * k + R, cy * k + R], -ang, ang, fill=color + (255,), width=round(w))
        for yy in (y0, y1):  # round caps
            d.ellipse([x0 * k - w / 2, yy * k - w / 2, x0 * k + w / 2, yy * k + w / 2], fill=color + (255,))
    return img.resize((size, size), Image.LANCZOS)


def glow(img, center, radius, color, alpha):
    layer = Image.new('RGBA', img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    cx, cy = center
    d.ellipse([cx - radius, cy - radius, cx + radius, cy + radius], fill=color + (alpha,))
    layer = layer.filter(ImageFilter.GaussianBlur(radius / 2))
    img.paste(layer, (0, 0), layer)


def dmg_background(scale):
    """Night sky fading to a pale horizon. Finder draws the icon labels black
    on any custom background, even in Dark Mode, so the labels (under the icons
    at icon_y) have to sit on the light part, as in Cascade's window."""
    W, H, y = DMG['width'] * scale, DMG['height'] * scale, DMG['icon_y'] * scale
    img = gradient(W, H, [(0, NIGHT), (0.36, INK), (0.50, (0x3B, 0x31, 0x6E)),
                          (0.57, (0xC9, 0xBE, 0xF0)), (1, MIST)]).convert('RGBA')
    stars(img, 170, 0.54, 11, scale)
    glow(img, (int(W * 0.86), int(H * 0.15)), 60 * scale, LAVENDER, 70)
    mark = draw_mark(44 * scale, background=False)
    img.paste(mark, (int(W * 0.86) - mark.width // 2, int(H * 0.15) - mark.height // 2), mark)
    # The arrow from the app to Applications.
    layer = Image.new('RGBA', img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    a, b, lw = (DMG['app_x'] + 102) * scale, (DMG['link_x'] - 102) * scale, round(2.2 * scale)
    white = (255, 255, 255, 180)
    d.line([(a, y), (b, y)], fill=white, width=lw)
    d.line([(b - 13 * scale, y - 10 * scale), (b, y), (b - 13 * scale, y + 10 * scale)], fill=white, width=lw, joint='curve')
    img.paste(layer, (0, 0), layer)
    name = 'dmg-background.png' if scale == 1 else f'dmg-background@{scale}x.png'
    img.convert('RGB').save(os.path.join(OUT, name))
    print('  ' + name)


def installer_sidebar():
    W, H = 164, 314
    img = gradient(W, H, [(0, INK), (1, NIGHT)]).convert('RGBA')
    stars(img, 45, 0.9, 5, 1)
    glow(img, (W // 2, 118), 70, LAVENDER, 60)
    mark = draw_mark(96)
    img.paste(mark, ((W - 96) // 2, 70), mark)
    img.convert('RGB').save(os.path.join(OUT, 'installer-sidebar.bmp'))
    print('  installer-sidebar.bmp')


def installer_header():
    W, H = 150, 57
    img = Image.new('RGBA', (W, H), INK + (255,))
    mark = draw_mark(41, background=False)
    img.paste(mark, (W - 41 - 8, 8), mark)
    img.convert('RGB').save(os.path.join(OUT, 'installer-header.bmp'))
    print('  installer-header.bmp')


def linux_icons():
    src = Image.open(os.path.join(OUT, 'icon.png')).convert('RGBA')
    d = os.path.join(OUT, 'linux-icons')
    os.makedirs(d, exist_ok=True)
    for n in LINUX_SIZES:
        src.resize((n, n), Image.LANCZOS).save(os.path.join(d, f'{n}x{n}.png'))
    print('  linux-icons/ (' + ', '.join(map(str, LINUX_SIZES)) + ')')


if __name__ == '__main__':
    print('Writing Crosscurrent installer art into assets/')
    dmg_background(1)
    dmg_background(2)
    installer_sidebar()
    installer_header()
    linux_icons()
