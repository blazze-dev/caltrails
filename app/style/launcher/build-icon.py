"""Builds CalTrails' launcher icon into android/ and the web favicon from AppIcon-1024.png.

  python3 app/style/launcher/build-icon.py [--check]

AppIcon-1024.png is the opaque, full-bleed art (a grizzly, a red star, grass, a red stripe).
Nothing is redrawn.

Writes, under android/app/src/main/res:
  values/ic_launcher_background.xml          the art's top-edge cream
  mipmap-<density>/ic_launcher_foreground.png the art at 62 dp inside the 108 dp adaptive canvas,
                                             its edge pixels stretched to the canvas edge so it
                                             stays full-bleed under any launcher mask
  mipmap-<density>/ic_launcher.png, ic_launcher_round.png  for Android 7, which has no adaptive icons
and app/public/favicon.png and apple-touch-icon.png.
--check renders nothing and fails if the background colour file is stale.
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
APP = HERE.parent.parent
RES = APP.parent / "android/app/src/main/res"
SRC = Image.open(HERE / "AppIcon-1024.png").convert("RGBA")
GROUND = "#{:02X}{:02X}{:02X}".format(*SRC.getpixel((512, 0))[:3])
HEAD = "<!-- Generated from app/style/launcher/AppIcon-1024.png by app/style/launcher/build-icon.py. Do not edit by hand. -->"
BG_XML = f'<?xml version="1.0" encoding="utf-8"?>\n{HEAD}\n<resources>\n    <color name="ic_launcher_background">{GROUND}</color>\n</resources>\n'
DENSITIES = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
ART_DP = 62  # the middle 66 dp always shows; the star in the corner needs the extra margin

bg_file = RES / "values/ic_launcher_background.xml"
if "--check" in sys.argv:
    ok = bg_file.exists() and bg_file.read_text() == BG_XML
    print("icon files match the art" if ok else f"STALE {bg_file}")
    sys.exit(0 if ok else 1)

def bleed(art, size):
    """art centred on a size x size canvas, each edge pixel stretched out to the canvas edge."""
    out = Image.new("RGBA", (size, size))
    x = y = (size - art.width) // 2
    top = art.crop((0, 0, art.width, 1)).resize((size, y)) if y else None
    bottom = art.crop((0, art.height - 1, art.width, art.height)).resize((size, size - y - art.height))
    left = art.crop((0, 0, 1, art.height)).resize((x, art.height))
    right = art.crop((art.width - 1, 0, art.width, art.height)).resize((size - x - art.width, art.height))
    # Corners take the nearest corner pixel, so the four sides meet without a seam.
    for box, px in (
        ((0, 0, x, y), art.getpixel((0, 0))), ((x + art.width, 0, size, y), art.getpixel((art.width - 1, 0))),
        ((0, y + art.height, x, size), art.getpixel((0, art.height - 1))),
        ((x + art.width, y + art.height, size, size), art.getpixel((art.width - 1, art.height - 1))),
    ):
        out.paste(Image.new("RGBA", (box[2] - box[0], box[3] - box[1]), px), box[:2])
    out.paste(top, (0, 0)); out.paste(bottom, (0, y + art.height))
    out.paste(left, (0, y)); out.paste(right, (x + art.width, y)); out.paste(art, (x, y))
    return out

def rounded(img, round_shape):
    mask = Image.new("L", (img.width * 4, img.height * 4), 0)
    d = ImageDraw.Draw(mask)
    box = [0, 0, mask.width - 1, mask.height - 1]
    d.ellipse(box, fill=255) if round_shape else d.rounded_rectangle(box, radius=mask.width * 0.22, fill=255)
    out = img.copy()
    out.putalpha(mask.resize(img.size, Image.LANCZOS))
    return out

bg_file.parent.mkdir(parents=True, exist_ok=True)
bg_file.write_text(BG_XML)
for name, scale in DENSITIES.items():
    d = RES / f"mipmap-{name}"
    d.mkdir(parents=True, exist_ok=True)
    canvas = round(108 * scale)
    art_px = round(ART_DP * scale)
    bleed(SRC.resize((art_px, art_px), Image.LANCZOS), canvas + (canvas - art_px) % 2).crop((0, 0, canvas, canvas)).save(d / "ic_launcher_foreground.png")
    legacy = round(48 * scale)
    base = SRC.resize((legacy, legacy), Image.LANCZOS)
    rounded(base, False).save(d / "ic_launcher.png")
    # A circle cuts the star's corner, so the round icon shows the art at 86%, edges stretched.
    inner = round(legacy * 0.86)
    rounded(bleed(SRC.resize((inner, inner), Image.LANCZOS), legacy + (legacy - inner) % 2).crop((0, 0, legacy, legacy)), True).save(d / "ic_launcher_round.png")

pub = APP / "public"
SRC.resize((512, 512), Image.LANCZOS).save(pub / "favicon.png")
SRC.resize((180, 180), Image.LANCZOS).save(pub / "apple-touch-icon.png")
print("wrote the background colour, 5 foregrounds, 10 legacy icons, favicon.png and apple-touch-icon.png")
