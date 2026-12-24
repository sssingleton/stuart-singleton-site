#!/usr/bin/env python3
"""Guess Stuart's rating for photos he hasn't rated, say how sure, and pick the few worth asking about.

Guesses are saved apart from his ratings and never touch them. What it learned from testing (Dec 2026): he rates
look-alike pictures the same, so a guess is good when he has rated something close to it, and no better than
"3 stars" when he hasn't. So confidence comes from testing on photos held back, and the unsure ones go to him,
starting with the photo that settles the most others.

Needs numpy, scikit-learn, pillow, onnxruntime, and clip.onnx (CLIP ViT-B/32 image half) next to this file.

A guess is worked out once per photo and saved with its date and method version. `new` guesses only the photos it is
handed. The method is taught once and kept in taste.pkl; every 100 new ratings, Goods and Cuts it is taught again, which
makes a new version, and only then are the older guesses redone.
  learn.py --test     print how it does on held-back photos
"""
import concurrent.futures, datetime, io, os, pickle, sys, urllib.request
import numpy as np
from sklearn.ensemble import ExtraTreesClassifier
from sklearn.isotonic import IsotonicRegression
from sklearn.model_selection import KFold
from catalog import call

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, 'pictures.npz')
TASTE = os.path.join(HERE, 'taste.pkl')
ENOUGH = 100  # new ratings before it is taught again
STARS = np.arange(1, 6)


def pictures(rows):
    """One 512-number description per photo file, made once and kept."""
    have, came = {}, {}
    if os.path.exists(CACHE):
        z = np.load(CACHE); have = dict(zip(z['ids'].tolist(), z['e']))
        if 'look' in z: came = dict(zip(z['ids'].tolist(), z['look'].tolist()))
    # read again only if the file changed: its look (the saved fingerprint) differs from the one it had then
    new = [r for r in rows if r['id'] not in have or r.get('new_file') or (r.get('look') and came.get(r['id'], '') not in ('', r['look']))]
    skip = {r['id'] for r in new}; first = [r for r in rows if r['id'] not in skip and r.get('look') and not came.get(r['id'])]
    def keep_all():
        with open(CACHE + '.new', 'wb') as f: np.savez(f, ids=np.array(list(have)), e=np.stack(list(have.values())), look=np.array([came.get(k, '') for k in have]))
        os.replace(CACHE + '.new', CACHE)
    if first:
        for r in first: came[r['id']] = r['look']  # read before looks were kept
        if not new: keep_all()
    if new:
        import onnxruntime
        from PIL import Image
        net = onnxruntime.InferenceSession(os.path.join(HERE, 'clip.onnx'), providers=['CPUExecutionProvider'])
        def load(r):
            url = r['src'].replace('/object/public/', '/render/image/public/') + '?width=500&quality=70&resize=contain'
            for _ in range(3):
                try:
                    im = Image.open(io.BytesIO(urllib.request.urlopen(url, timeout=40).read())).convert('RGB'); break
                except OSError: im = None
            if im is None: return None
            s = 224 / min(im.size); im = im.resize((round(im.width * s), round(im.height * s)), Image.BICUBIC)
            x, y = (im.width - 224) // 2, (im.height - 224) // 2
            a = np.asarray(im.crop((x, y, x + 224, y + 224)), np.float32) / 255
            return ((a - [0.48145466, 0.4578275, 0.40821073]) / [0.26862954, 0.26130258, 0.27577711]).transpose(2, 0, 1).astype(np.float32)
        with concurrent.futures.ThreadPoolExecutor(8) as pool:
            for k in range(0, len(new), 64):
                part = [(r, p) for r, p in zip(new[k:k + 64], pool.map(load, new[k:k + 64])) if p is not None]
                if not part: continue
                e = net.run(['image_embeds'], {'pixel_values': np.stack([p for _, p in part])})[0]
                for (r, _), v in zip(part, e / np.linalg.norm(e, axis=1, keepdims=True)): have[r['id']] = v.astype(np.float32); came[r['id']] = r.get('look') or ''
                keep_all()
        print('new pictures read:', len(new))
    return have


def trees(X, y): return ExtraTreesClassifier(200, min_samples_leaf=4, max_features=.1, n_jobs=-1, random_state=0).fit(X, y)


def odds(X, y, Q, model=None):
    """Chance of each star count: a vote by the closest rated photos, blended with a general taste model."""
    model = model or trees(X, y)
    general = np.zeros((len(Q), 5)); general[:, model.classes_.astype(int) - 1] = model.predict_proba(Q)
    sim = Q @ X.T; near = np.argsort(-sim, 1)[:, :12]; s = np.take_along_axis(sim, near, 1)
    w = np.exp(45 * (s - s[:, :1])); w /= w.sum(1, keepdims=True)
    vote = np.stack([(w * (y[near] == r)).sum(1) for r in STARS], 1)
    trust = .95 / (1 + np.exp(-28 * (s[:, :1] - .87)))
    return trust * vote + (1 - trust) * general


def guess(p):
    """The star count most likely to be within one of his, and that likelihood before calibration."""
    within = np.stack([p[:, max(0, r - 1):r + 2].sum(1) for r in range(5)], 1)
    mean = p @ STARS
    best = (within - 1e-3 * np.abs(STARS - mean[:, None])).argmax(1)
    return best + 1, within[np.arange(len(p)), best]


def held_back(X, y):
    p = np.zeros((len(y), 5))
    for tr, te in KFold(6, shuffle=True, random_state=1).split(X): p[te] = odds(X[tr], y[tr], X[te])
    stars, raw = guess(p)
    return stars, raw, np.abs(stars - y) <= 1


def rated():
    rows = [r for r in call('learning_set', {}) if r['stars'] and not r['same_as']]
    pic = pictures(rows); rows = [r for r in rows if r['id'] in pic]
    return np.stack([pic[r['id']] for r in rows]), np.array([r['stars'] for r in rows])


def teach(version):
    """Learn his taste from every rating so far. Reads the ratings once; writes nothing to the catalog."""
    at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    X, y = rated(); stars, raw, hit = held_back(X, y)
    t = {'version': version, 'taught': at, 'X': X, 'y': y, 'trees': trees(X, y),
         'sure': IsotonicRegression(y_min=0, y_max=.99, out_of_bounds='clip').fit(raw, hit)}
    c = t['sure'].predict(raw)
    print(f'taste version {version}: {len(y)} rated. Held back: {hit.mean():.0%} within one star (always saying 3: {(np.abs(3 - y) <= 1).mean():.0%}); '
          f'when at least 85% sure: {hit[c >= .85].mean():.0%} of {(c >= .85).sum()}; when not: {hit[c < .85].mean():.0%}')
    return t


def taste():
    """The method as last taught. The version number has its own small file, so a damaged taste.pkl can't bring back an old one."""
    v = int(open(TASTE + '.version').read()) if os.path.exists(TASTE + '.version') else 1
    try: return pickle.load(open(TASTE, 'rb'))
    except FileNotFoundError: pass
    except Exception as e: print('taste.pkl is damaged, teaching it again:', type(e).__name__)
    t = teach(v); keep(t); return t


def keep(t):
    pickle.dump(t, open(TASTE + '.new', 'wb')); os.replace(TASTE + '.new', TASTE)
    with open(TASTE + '.version.new', 'w') as f: f.write(str(t['version']))
    os.replace(TASTE + '.version.new', TASTE + '.version')


def method(t): return f"look-alikes + taste, {t['version']}"


def new(rows, t):
    """Guess for these photos only: [{'id', 'src'}]. Returns how many were saved."""
    pic = pictures(rows); rows = [r for r in rows if r['id'] in pic]
    if not rows: return 0
    s, w = guess(odds(t['X'], t['y'], np.stack([pic[r['id']] for r in rows]), t['trees'])); conf = t['sure'].predict(w)
    # unsure ones join the end of the list of photos to ask about, least sure first
    line = {k: 1000 + n for n, k in enumerate(sorted((k for k in range(len(rows)) if conf[k] < .85), key=lambda k: conf[k]))}
    out = call('predictions', {'model': method(t), 'rows': [{'id': r['id'], 'stars': int(s[k]), 'confidence': round(float(conf[k]), 2), 'ask': line.get(k)} for k, r in enumerate(rows)]})
    return out['rows']


if __name__ == '__main__':
    if '--test' not in sys.argv: sys.exit(__doc__)
    teach(0)
