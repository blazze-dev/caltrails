#!/usr/bin/env python3
# Design plan V5: Anton, Fraunces and Bungee carry no tabular figures, so a ticking clock or a
# column of distances jitters in the three themes that draw numbers in them (Blaze, Alpenglow,
# Trip Report). This gives the digits 0 to 9 one advance, the widest digit's, and centres each
# outline in it, the way a font's own tnum set is drawn. Every other glyph is untouched.
#
#   python3 apps/caltrails/app/style/tabular-digits.py [--check]
#
# Runs on the woff2 files in app/public/fonts/ in place and is idempotent: a font whose digits
# already share one advance is left alone. --check exits 1 when a font still needs it.
# The three fonts are under the SIL Open Font License 1.1 with no Reserved Font Name, which allows
# a modified copy; the licence files beside them still apply.
import sys
from pathlib import Path

from fontTools.ttLib import TTFont

FONTS = ["anton-400", "fraunces-600", "bungee-400"]
DIR = Path(__file__).resolve().parent.parent / "public" / "fonts"
check = "--check" in sys.argv
pending = []

for name in FONTS:
    path = DIR / f"{name}.woff2"
    font = TTFont(path)
    cmap = font.getBestCmap()
    hmtx = font["hmtx"]
    glyf = font["glyf"]
    digits = [cmap[ord(c)] for c in "0123456789"]
    widths = {hmtx[g][0] for g in digits}
    if len(widths) == 1:
        print(f"{name}: digits already share one advance ({widths.pop()})")
        continue
    pending.append(name)
    if check:
        print(f"{name}: digits have {len(widths)} advances")
        continue
    target = max(widths)
    for g in digits:
        adv, lsb = hmtx[g]
        shift = round((target - adv) / 2)
        glyph = glyf[g]
        if glyph.isComposite():
            for comp in glyph.components:
                comp.x += shift
        elif glyph.numberOfContours > 0:
            coords = glyph.getCoordinates(glyf)[0]
            coords.translate((shift, 0))
        glyph.recalcBounds(glyf)
        hmtx[g] = (target, lsb + shift)
    font.flavor = "woff2"
    font.save(path)
    print(f"{name}: digits set to {target} units, outlines centred")

if check and pending:
    sys.exit(1)
