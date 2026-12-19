#!/usr/bin/env python3
"""
Share card for stuartsingleton.com/fonts (1200x630), in the page's look:
charcoal paper, a stack of smooth light-grey specimen cards on top, and one
fine grain over everything. The front card flips through the library faces.

Frame 0 is the FINISHED card (SSS Display Cut), so platforms that read one
frame still get a complete image. The faces are read straight out of
labs/type-library/library-data.js, so new library fonts show up on a re-render.

    cd _og_build && python3 render_fonts.py      # -> frames_fonts/ + poster_fonts.png
    (see README.md for the ffmpeg lines that make og-fonts-v1.mp4 / .gif / .jpg)
"""
import base64, io, os, random, re
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageChops

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FONTS = os.path.join(HERE, "fonts")
OUT = os.path.join(HERE, "frames_fonts")
os.makedirs(OUT, exist_ok=True)
for f in os.listdir(OUT):
    if f.endswith(".png"):
        os.remove(os.path.join(OUT, f))

W, H = 1200, 630
FPS = 15
HOLD = 9            # frames each face stays up
SWAP = 3            # frames of the slide between faces
BG = (43, 43, 43)
INK = (228, 229, 225)
DIM = (155, 156, 151)
CARD = (228, 229, 225)
CARD_INK = (35, 35, 35)
CARD_DIM = (113, 114, 109)
CARD_LINE = (201, 202, 196)
random.seed(7)

MONO = os.path.join(FONTS, "ShareTechMono.ttf")
SANS = os.path.join(FONTS, "DMSans.ttf")
DISP = os.path.join(FONTS, "SSSDisplay-Cut.ttf")

# ---------- library faces, read from the page's data file -------------------
src = open(os.path.join(ROOT, "labs", "type-library", "library-data.js"), encoding="utf-8").read()
faces = {}
for m in re.finditer(r"\{n:'([^']*)',c:'([^']*)',fam:'[^']*',b64:'([^']*)'", src):
    faces[m.group(1)] = (m.group(2), base64.b64decode(m.group(3)))
more = os.path.join(ROOT, "labs", "type-library", "library-more.js")
if os.path.exists(more):
    for m in re.finditer(r"\{n:'([^']*)',c:'([^']*)',fam:'[^']*',b64:'([^']*)'", open(more, encoding="utf-8").read()):
        faces.setdefault(m.group(1), (m.group(2), base64.b64decode(m.group(3))))
ORDER = ["SSS Display Cut", "Untitled Drip", "Untitled Groovy", "Untitled Rope",
         "Untitled Heavy Slab", "Untitled Wide", "SSS Display Triple", "Untitled Bead",
         "Untitled Torn", "Untitled Parlor", "Untitled Pixel", "Untitled Fold"]
ORDER = [n for n in ORDER if n in faces] or list(faces)[:12]
TOTAL = len(faces)

def face_font(name, size):
    return ImageFont.truetype(io.BytesIO(faces[name][1]), size)

# ---------- paper + grain ----------------------------------------------------
def noise(w, h, scale):
    small = Image.effect_noise((max(1, w // scale), max(1, h // scale)), 64).convert("L")
    return small.resize((w, h), Image.BICUBIC)

def paper(w, h, base, strength):
    n = Image.blend(noise(w, h, 1), noise(w, h, 3), 0.5).filter(ImageFilter.GaussianBlur(0.6))
    relief = n.filter(ImageFilter.EMBOSS)                       # lit bumps around 128
    fib = Image.effect_noise((w // 40 + 1, h), 50).convert("L").resize((w, h), Image.BICUBIC)
    img = Image.new("RGB", (w, h), base)
    shade = ImageChops.blend(relief, fib, 0.12)
    dark = Image.eval(shade, lambda v: max(0, 128 - v) * strength)
    light = Image.eval(shade, lambda v: max(0, v - 128) * strength * 0.6)
    img = ImageChops.subtract(img, Image.merge("RGB", (dark,) * 3))
    img = ImageChops.add(img, Image.merge("RGB", (light,) * 3))
    return img

GRAIN = Image.effect_noise((W, H), 40).convert("L")

def add_grain(img, amt=0.06):
    g = Image.merge("RGB", (GRAIN,) * 3)
    over = ImageChops.overlay(img, g)
    return Image.blend(img, over, amt)

BASE = paper(W, H, BG, 0.42)

# ---------- type -------------------------------------------------------------
f_kick = ImageFont.truetype(MONO, 15)
f_url = ImageFont.truetype(MONO, 17)
f_big = ImageFont.truetype(DISP, 236)
f_sub = ImageFont.truetype(SANS, 25)
f_lab = ImageFont.truetype(SANS, 17)
f_cnt = ImageFont.truetype(SANS, 17)

def tracked(d, xy, text, font, fill, track):
    x, y = xy
    for ch in text:
        d.text((x, y), ch, font=font, fill=fill)
        x += d.textlength(ch, font=font) + track
    return x

# ---------- cards ------------------------------------------------------------
CX, CY, CW, CH = 612, 66, 528, 474
R = 26

def card_layer(fill, angle, dx, dy, shadow=True):
    pad = 80
    lay = Image.new("RGBA", (CW + pad * 2, CH + pad * 2), (0, 0, 0, 0))
    if shadow:
        sh = Image.new("L", lay.size, 0)
        ImageDraw.Draw(sh).rounded_rectangle((pad + 4, pad + 18, pad + CW - 4, pad + CH + 14), R, fill=150)
        sh = sh.filter(ImageFilter.GaussianBlur(22))
        lay.paste((0, 0, 0, 255), (0, 0), sh)
    ImageDraw.Draw(lay).rounded_rectangle((pad, pad, pad + CW, pad + CH), R, fill=fill + (255,))
    if angle:
        lay = lay.rotate(angle, resample=Image.BICUBIC, center=(pad + CW / 2, pad + CH / 2))
    return lay, (CX - pad + dx, CY - pad + dy)

BACK = BASE.copy().convert("RGBA")
for fill, ang, dx, dy in [((190, 191, 186), -6.5, -26, 16), ((208, 209, 204), 3.5, 14, 6)]:
    lay, at = card_layer(fill, ang, dx, dy)
    BACK.alpha_composite(lay, at)
lay, at = card_layer(CARD, 0, 0, 0)
BACK.alpha_composite(lay, at)
BACK = BACK.convert("RGB")

d = ImageDraw.Draw(BACK)
x = tracked(d, (62, 112), "TYPE LIBRARY", f_kick, DIM, 2.6)
d.line((x + 14, 121, x + 58, 121), fill=DIM, width=1)
tracked(d, (x + 72, 112), "STUART SINGLETON", f_kick, DIM, 2.6)
d.text((56, 150), "FONTS", font=f_big, fill=INK)
d.text((62, 400), f"{TOTAL} typefaces, plus a lab that", font=f_sub, fill=DIM)
d.text((62, 434), "turns your handwriting into a font.", font=f_sub, fill=DIM)
tracked(d, (62, 540), "STUARTSINGLETON.COM/FONTS", f_url, INK, 2.4)
d.line((62, 566, 340, 566), fill=(90, 90, 88), width=1)

# card furniture that never changes
d.text((CX + 26, CY + 24), "Font:", font=f_lab, fill=CARD_DIM)
d.text((CX + 26, CY + 47), "Style:", font=f_lab, fill=CARD_DIM)
d.line((CX + 26, CY + CH - 92, CX + CW - 26, CY + CH - 92), fill=CARD_LINE, width=1)

def ease(t):
    t = max(0.0, min(1.0, t))
    return 1 - (1 - t) ** 3

def draw_face(img, name, offset, alpha, labels=True):
    """the parts of the front card that change with the face"""
    cat = faces[name][0]
    layer = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    a = int(255 * alpha)
    if labels:
        ld.text((86, 24), name, font=f_lab, fill=CARD_INK)
        ld.text((86, 47), cat, font=f_lab, fill=CARD_INK)
    big = face_font(name, 250)
    bb = ld.textbbox((0, 0), "Aa", font=big)
    gx = (CW - (bb[2] - bb[0])) / 2 - bb[0]
    gy = 92 + (CH - 92 - 110 - (bb[3] - bb[1])) / 2 - bb[1] + offset
    ld.text((gx, gy), "Aa", font=big, fill=CARD_INK + (a,))
    strip = face_font(name, 30)
    ld.text((26, CH - 72), "ABCDEFGHIJKLM 0123456789", font=strip, fill=CARD_INK + (a,))
    # keep the glyphs inside the card's rounded shape
    mask = Image.new("L", (CW, CH), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, CW - 1, CH - 1), R, fill=255)
    layer.putalpha(ImageChops.multiply(layer.getchannel("A"), mask))
    img.alpha_composite(layer, (CX, CY))

def frame(i):
    k, j = divmod(i, HOLD)
    img = BACK.copy().convert("RGBA")
    name, nxt = ORDER[k % len(ORDER)], ORDER[(k + 1) % len(ORDER)]
    if j < HOLD - SWAP:
        draw_face(img, name, 0, 1)
        n = k
    else:
        t = ease((j - (HOLD - SWAP) + 1) / SWAP)
        draw_face(img, name, -34 * t, 1 - t, labels=t <= 0.5)
        draw_face(img, nxt, 34 * (1 - t), t, labels=t > 0.5)
        n = k + 1 if t > 0.5 else k
    d = ImageDraw.Draw(img)
    cnt = f"{n % len(ORDER) + 1:02d} / {TOTAL:02d}"
    d.text((CX + CW - 26 - d.textlength(cnt, font=f_cnt), CY + 24), cnt, font=f_cnt, fill=CARD_DIM)
    # progress along the card's rule, one sweep per loop
    p = i / (HOLD * len(ORDER) - 1)
    if p > 0: d.line((CX + 26, CY + CH - 92, CX + 26 + int((CW - 52) * p), CY + CH - 92), fill=CARD_INK, width=2)
    return add_grain(img.convert("RGB"))

NF = HOLD * len(ORDER)
for i in range(NF):
    frame(i).save(os.path.join(OUT, f"f{i:03d}.png"))
frame(0).save(os.path.join(HERE, "poster_fonts.png"))
print(f"{NF} frames, {NF / FPS:.1f}s loop, faces: {', '.join(ORDER)}")
