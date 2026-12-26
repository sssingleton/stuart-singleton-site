"""A second look at every match between a posted picture and the photo library.

posted_tracker compares whole pictures, so a slide posted with a plain border around it was missed (over 100 of them, Dec
2026), and a nearly blank photo could "match" a slide of text. This cuts the border off, lines the photo up with the slide,
and compares both the tones and the outlines. It works on the saved thumbnails: nothing is downloaded.

Tuned Dec 24 2026 on all 1,097 slides, by eye. In between the lines below right and wrong overlap, so there an old match
stands and a new one is not made; the ones a person settled are in ig-posted/by_eye.json.
"""
import os
import numpy as np
from PIL import Image

FOUND = {'IMAGE': 0.72, 'VIDEO': 0.76}  # a match from here up; covers of videos carry text, and wrong ones reach 0.70
KEEP, CLEARLY = 0.45, 0.08              # an old match below KEEP is wrong; another photo wins only if it fits this much better
SURE = 0.8                              # unless the matcher's own outline score is this high: a tight crop, which this check can't line up
CROPS = [(1, .5), (1, 0), (1, 1), (1, .25), (1, .75), (.93, .5), (.85, .5)]  # (share of the photo, where along it)


def unframed(a):
    """The slide without its plain border, or the slide itself when it has none."""
    h, w = a.shape; t, b, l, r = 0, h, 0, w; plain = lambda line: line.std() < 4
    while t < h // 4 and plain(a[t]): t += 1
    while b > h * 3 // 4 and plain(a[b - 1]): b -= 1
    while l < w // 4 and plain(a[t:b, l]): l += 1
    while r > w * 3 // 4 and plain(a[t:b, r - 1]): r -= 1
    return a if (t, b, l, r) == (0, h, 0, w) else a[t + 1:b - 1, l + 1:r - 1]


def print_of(a, n=32):
    x = np.asarray(Image.fromarray(a.astype(np.float32)).resize((n, n), Image.BOX), np.float32); gy, gx = np.gradient(x)
    out = [z - z.mean() for z in (x, np.hypot(gx, gy))]
    return [(z / (np.linalg.norm(z) + 1e-6)).ravel() for z in out]


def crop(a, shape, share, at):
    h, w = a.shape; ch, cw = (h, h * shape) if w / h > shape else (w / shape, w); ch *= share; cw *= share
    y, x = (h - ch) * at, (w - cw) * at; return a[int(y):int(y + ch), int(x):int(x + cw)]


def scores(slides, photos):
    """{slide: how well it fits each photo, -1 to 1, in the order of `photos`}. Both are lists of gray thumbnails."""
    out = np.full((len(slides), len(photos)), -1.0, np.float32); groups = {}
    for i, s in enumerate(slides):
        plain = unframed(s)
        for v in [s] if plain is s else [s, plain]: groups.setdefault(round(v.shape[1] / v.shape[0] * 25) / 25, []).append((i, print_of(v)))
    for shape, views in groups.items():
        tone, line = (np.stack([v[k] for _, v in views]) for k in (0, 1))
        for share, at in CROPS:
            p = [print_of(crop(a, shape, share, at)) for a in photos]
            fit = np.minimum(tone @ np.stack([v[0] for v in p]).T, line @ np.stack([v[1] for v in p]).T)
            for (i, _), row in zip(views, fit): out[i] = np.maximum(out[i], row)
    return out


def check(rows, thumbs, library, by_eye=None):
    """Go over classify.py's rows [post, slide, type, source, key, why, ...]: add a match it missed, swap one that another
    photo clearly beats, drop one that does not hold. A photo is given to one slide of a post, the one it fits best.
    `by_eye`: what a person settled, {(post, slide): (source, key), or None for no photo}."""
    by_eye = by_eye or {}; names = [k for k, v in library.items() if v is not None]; at = {k: i for i, k in enumerate(names)}
    rows = [list(r) for r in rows]; slide = lambda r: (r[0], r[1]); photo = lambda r: (r[3], r[4])
    post = lambda r: os.path.dirname(str(r[1])) or r[0]  # a feed folder's slides are named by path
    todo = [r for r in rows if slide(r) not in by_eye and thumbs.get(slide(r)) is not None]
    fit = scores([thumbs[slide(r)] for r in todo], [library[k] for k in names]) if todo and names else []
    better = []; wrong = lambda r, old: r[5] and old < KEEP and r[6] < SURE
    for r, f in zip(todo, fit):
        if r[5] and photo(r) not in at: continue  # its photo has no thumbnail to compare
        old = float(f[at[photo(r)]]) if r[5] else -1.0; need = max(FOUND.get(r[2], FOUND['VIDEO']), old + CLEARLY)
        if f.max() >= need: better.append((float(f.max()), need, old, r, f))
        elif wrong(r, old): r[5] = None
    for r in rows:
        if slide(r) in by_eye: r[3:6] = [*by_eye[slide(r)], 'by eye'] if by_eye[slide(r)] else [r[3], r[4], None]
    moving = {id(b[3]) for b in better}; taken = {(post(r), photo(r)) for r in rows if r[5] and id(r) not in moving}
    for _, need, old, r, f in sorted(better, key=lambda b: -b[0]):
        pick = next((names[j] for j in np.argsort(-f) if f[j] >= need and (post(r), names[j]) not in taken), None)
        if pick: r[3:6] = [*pick, 'strong']
        elif wrong(r, old): r[5] = None
        if r[5]: taken.add((post(r), photo(r)))
    return rows
