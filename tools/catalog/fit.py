"""How well each new photo would crop to a tall bookmark, scored once from its saved thumbnail. A script's guess at the
shape only: what is picked, and any crop set by eye, comes later and is never touched here.

It tries strips across the photo and favors one that holds the subject, has a calm stretch for a quote, and does not cut
through anything busy at its sides. The strip found and a score out of 100 go to the catalog.
"""
import numpy as np
from PIL import Image
import catalog

SHAPE = 0.3  # width over height
METHOD = 'bookmark strip 0.3, v1'


def blur(a, k=4):
    h, w = a.shape; im = Image.fromarray(a.astype(np.float32))
    return np.asarray(im.resize((max(1, w // k), max(1, h // k)), Image.BOX).resize((w, h), Image.BILINEAR))


def bookmark(gray, color):
    """(score 0 to 1, [left, top, width, height] as shares of the photo), or None when no strip fits in it."""
    H, W = gray.shape
    if min(H, W) < 8: return None
    color = np.asarray(Image.fromarray(color.astype(np.uint8)).resize((W, H)), np.float32)
    dy, dx = np.gradient(gray.astype(np.float32)); edges = np.hypot(dx, dy)
    odd = np.linalg.norm(color - np.median(color.reshape(-1, 3), 0), axis=2)  # how far from the photo's usual color
    busy = blur(odd / (odd.mean() + 8) + edges / (edges.mean() + 2)); quiet = max(3, .45 * edges.mean() + 1.2); best = None
    if not busy.any(): return None  # one flat color
    for zoom in (1, .85, .7):
        h = int(H * zoom); w = int(h * SHAPE)
        if w >= W: continue
        for y in sorted({0, (H - h) // 2, H - h}):
            for x in range(0, W - w + 1, 3):
                s, g, c = (a[y:y + h, x:x + w] for a in (busy, gray, color))
                run = most = 0
                for still in edges[y:y + h, x:x + w].mean(1) < quiet: run = run + 1 if still else 0; most = max(most, run)
                side = (busy[y:y + h, max(0, x - 1):x + 1].mean() + busy[y:y + h, x + w - 1:x + w + 1].mean()) / 2
                v = (.27 * min(s.mean() / busy.mean() / 1.6, 1)                             # holds the subject
                     + .22 * min(most / h, .5) / .5                                         # calm stretch
                     + .16 * min((s.max() - np.percentile(s, 20)) / 6, 1)                   # something stands out
                     + .13 * min(np.percentile(g, 96) - np.percentile(g, 4), 180) / 180     # contrast
                     + .1 * min((c.max(2) - c.min(2)).mean() / 70, 1)                       # color
                     + .12 * (1 - min(side / (s.mean() + 1e-6), 1.5) / 1.5))                # clean sides
                if best is None or v > best[0]: best = (float(v), [round(x / W, 3), round(y / H, 3), round(w / W, 3), round(h / H, 3)])
    return best


def new(gray, color, done):
    """Score the site photos not in `done` (their numbers). Returns the numbers finished now."""
    ids = [k[1] for k in gray if k[0] == 'site' and k[1] not in done and gray[k] is not None and color.get(k) is not None]
    found = {i: bookmark(gray[('site', i)], color[('site', i)]) for i in ids}
    rows = [{'id': f'PH-{int(i):04d}', 'product': 'bookmark', 'fit': round(f[0] * 100), 'crop': f[1], 'method': METHOD} for i, f in found.items() if f]
    if rows:
        out = catalog.call('products', {'rows': rows})
        if 'error' in out: raise RuntimeError(out['error'])
        print('Bookmark scores:', len(rows), 'photos,', out['changed'], 'saved')
    return ids
