#!/usr/bin/env python3
"""Guess Stuart's rating for photos he hasn't rated, say how sure, and pick the few worth asking about.

Guesses are saved apart from his ratings and never touch them. What it learned from testing (Dec 2026): he rates
look-alike pictures the same, so a guess is good when he has rated something close to it, and no better than
"3 stars" when he hasn't. So confidence comes from testing on photos held back, and the unsure ones go to him,
starting with the photo that settles the most others.

Needs numpy, scikit-learn, pillow, onnxruntime, and clip.onnx (CLIP ViT-B/32 image half) next to this file.
  learn.py            guess and save
  learn.py --test     only print how it does on held-back photos
"""
import concurrent.futures, hashlib, io, json, os, sys, urllib.request
import numpy as np
from sklearn.ensemble import ExtraTreesClassifier
from sklearn.isotonic import IsotonicRegression
from sklearn.model_selection import KFold
from catalog import call

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, 'pictures.npz')
STARS = np.arange(1, 6)


def pictures(rows):
    """One 512-number description per photo, made once and kept."""
    have = {}
    if os.path.exists(CACHE):
        z = np.load(CACHE); have = dict(zip(z['ids'].tolist(), z['e']))
    new = [r for r in rows if r['id'] not in have]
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
                for (r, _), v in zip(part, e / np.linalg.norm(e, axis=1, keepdims=True)): have[r['id']] = v.astype(np.float32)
                np.savez(CACHE, ids=np.array(list(have)), e=np.stack(list(have.values())))
        print('new pictures read:', len(new))
    return have


def odds(X, y, Q):
    """Chance of each star count: a vote by the closest rated photos, blended with a general taste model."""
    model = ExtraTreesClassifier(200, min_samples_leaf=4, max_features=.1, n_jobs=-1, random_state=0).fit(X, y)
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


def main():
    rows = [r for r in call('learning_set', {}) if not r['same_as']]
    mark = hashlib.sha256(json.dumps(sorted((r['id'], r['stars'], r['hidden']) for r in rows)).encode()).hexdigest()
    memo = os.path.join(HERE, 'last_learn.txt')
    if '--test' not in sys.argv and '--force' not in sys.argv and os.path.exists(memo) and open(memo).read() == mark:
        print('no new ratings, photos or notes since the last guess'); return
    pic = pictures(rows); rows = [r for r in rows if r['id'] in pic]
    X = np.stack([pic[r['id']] for r in rows]); y = np.array([r['stars'] or 0 for r in rows])
    R, U = np.where(y > 0)[0], np.where(y == 0)[0]
    stars, raw, hit = held_back(X[R], y[R])
    sure = IsotonicRegression(y_min=0, y_max=.99, out_of_bounds='clip').fit(raw, hit)
    c = sure.predict(raw)
    print(f'{len(R)} rated, {len(U)} not. Held back: {hit.mean():.0%} within one star (always saying 3: {(np.abs(3 - y[R]) <= 1).mean():.0%}); '
          f'when at least 85% sure: {hit[c >= .85].mean():.0%} of {(c >= .85).sum()}; when not: {hit[c < .85].mean():.0%}')
    if '--test' in sys.argv: return
    s, w = guess(odds(X[R], y[R], X[U])); conf = sure.predict(w)
    ask, left = {}, [k for k, i in enumerate(U) if conf[k] < .85 and not rows[i]['hidden']]
    settles = X[U] @ X[U].T > .87
    open_ = set(left)
    while left and len(ask) < 40:
        k = max(left, key=lambda k: (sum(settles[k][j] for j in open_), -conf[k]))
        ask[k] = len(ask) + 1; left.remove(k); open_ -= {j for j in open_ if settles[k][j]}
    out = call('predictions', {'model': 'look-alikes + taste, 1', 'rows': [
        {'id': rows[i]['id'], 'stars': int(s[k]), 'confidence': round(float(conf[k]), 2), 'ask': ask.get(k)} for k, i in enumerate(U)]})
    open(memo, 'w').write(mark)
    call('pairs', {})  # suggestions lean on ratings, so they follow every new guess
    vis = [k for k, i in enumerate(U) if not rows[i]['hidden']]
    print('saved', out, '| on the site and unrated:', len(vis), 'sure:', int((conf[vis] >= .85).sum()))


if __name__ == '__main__': main()
