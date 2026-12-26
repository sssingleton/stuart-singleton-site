#!/usr/bin/env python3
"""Guess Stuart's rating for photos he hasn't rated, say how sure, and pick the few worth asking about.

Guesses are saved apart from his ratings and never touch them. What testing on whole shoots showed (Dec 26, 2026): how he
rates one shoot says next to nothing about another, however alike the pictures look (0.07 correlation), but inside one
shoot (one day of shooting) look-alikes get nearly the same stars. So a guess counts only the photos he rated from the
same day, by how alike they look, on top of his overall habit. A shoot he hasn't touched gets "3, not sure", and he is
asked for the photo that settles the most others. The older method was tested on shuffled photos, which let it peek at a
shoot's own ratings, so it claimed more than it could do.

Needs numpy, pillow, onnxruntime, and clip.onnx (CLIP ViT-B/32 image half) next to this file.

`refresh` runs only when there is a new photo or a new rating, Good or Cut. It sends only guesses that changed, so one
new rating touches only that day's photos.
  learn.py --test     print how it does on whole days held back
"""
import concurrent.futures, datetime, io, json, os, sys, urllib.request
import numpy as np
from catalog import call

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, 'pictures.npz')
SENT = os.path.join(HERE, 'guesses.json')  # what was last sent, and when his ratings were last read
METHOD = 'same shoot look-alikes, 3'       # change it when the method below changes: every guess is then redone once
STARS = np.arange(1, 6)
SHARP, ALIKE, HABIT = 25, .9, 1  # chosen on held-back days: a photo that is 0.9 alike counts once, his overall habit counts as one photo
ENOUGH = 100                     # new ratings before his overall habit is worked out again; that can move every guess a little
SURE = .8                        # his bar: within one star on 8 of 10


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


def weights(Q, X):
    """How much each rated photo X says about each photo Q of the same shoot."""
    return np.exp(SHARP * (Q @ X.T - ALIKE))


def odds(w, y, habit):
    """Chance of each star count, from the rated photos of the same shoot and his overall habit."""
    v = w @ (y[:, None] == STARS) + HABIT * habit
    return v / v.sum(1, keepdims=True)


def guess(p):
    """Stars, and the chance they are within one of his. Among near ties for that chance, the likeliest star count wins."""
    within = np.stack([p[:, max(0, r - 1):r + 2].sum(1) for r in range(5)], 1)
    best = np.where(within >= within.max(1, keepdims=True) - .05, p, -1).argmax(1)
    return best + 1, within[np.arange(len(p)), best]


def habit(y): return (y[:, None] == STARS).mean(0)


def guess_all(E, shoot, stars, usual):
    """Stars and confidence for every photo; photos he rated keep 0. stars is 0 where he hasn't rated."""
    s, c = np.zeros(len(E), int), np.zeros(len(E))
    for d in np.unique(shoot[stars == 0]):
        here = shoot == d; q, r = np.where(here & (stars == 0))[0], np.where(here & (stars > 0))[0]
        s[q], c[q] = guess(odds(weights(E[q], E[r]), stars[r], usual))
    return s, c


def worth_asking(E, shoot, open_, can_ask):
    """The unsure photos to ask about, best first, with how many others each one settles. One that settles no other isn't asked.
    The number depends only on the photo's own shoot, so a rating elsewhere doesn't move it."""
    gains = []
    for d in np.unique(shoot[open_]):
        m = np.where((shoot == d) & open_)[0]; ask = can_ask[m]
        helps = np.minimum(1, weights(E[m], E[m])); np.fill_diagonal(helps, 0); left = np.ones(len(m))
        while ask.any():
            gain = np.where(ask, helps @ left, -1); b = int(gain.argmax())
            if gain[b] < .5: break
            gains.append((gain[b], m[b])); ask[b] = False; left *= 1 - helps[b]; left[b] = 0
    return [(int(i), float(g)) for g, i in sorted(gains, key=lambda g: (-g[0], g[1]))]


def photos(flagged=()):
    """Every photo that isn't a copy, with its picture description. Flagged ones have a new file, so their picture is read again."""
    rows = [dict(r, new_file=r['id'] in flagged) for r in call('learning_set', {}) if not r['same_as']]
    pic = pictures(rows); rows = [r for r in rows if r['id'] in pic]
    return rows, np.stack([pic[r['id']] for r in rows]), np.array([r['shoot'] for r in rows]), np.array([r['stars'] or 0 for r in rows])


def last():
    try: return json.load(open(SENT))
    except (FileNotFoundError, ValueError): return {}


def seen(): return last().get('read')


def refresh(todo=()):
    """Work out the guesses again and send the ones that changed. todo: photos the catalog has no current guess for. Returns how many were saved."""
    at = datetime.datetime.now(datetime.timezone.utc).isoformat(); want = {r['id'] for r in todo}
    rows, E, shoot, stars = photos({r['id'] for r in todo if r.get('new_file')})
    before = last(); before = before if before.get('method') == METHOD else {}
    usual, counted = before.get('habit'), before.get('counted', 0); n = int((stars > 0).sum())
    if usual is None or abs(n - counted) >= ENOUGH: usual, counted = habit(stars[stars > 0]).round(3).tolist(), n
    s, c = guess_all(E, shoot, stars, np.array(usual)); c = np.minimum(c, .95).round(2); open_ = (stars == 0) & (c < SURE)
    rank = {i: max(1, 1000 - round(10 * settles)) for i, settles in worth_asking(E, shoot, open_, open_ & np.array([not r['hidden'] for r in rows]))}  # lowest is asked first
    now = {r['id']: [int(s[i]), float(c[i]), rank.get(i)] for i, r in enumerate(rows) if not stars[i]}
    had = before.get('guesses', {})
    send = [{'id': k, 'stars': v[0], 'confidence': v[1], 'ask': v[2]} for k, v in now.items() if k in want or had.get(k) != v]
    saved = 0
    if send:
        out = call('predictions', {'model': METHOD, 'rows': send})
        if 'error' in out: raise RuntimeError(out['error'])
        saved = out['rows']
    with open(SENT + '.new', 'w') as f: json.dump({'method': METHOD, 'read': at, 'habit': usual, 'counted': counted, 'guesses': now}, f)
    os.replace(SENT + '.new', SENT)
    print(f'Guesses: {len(now)} photos without his stars, sure of {sum(v[1] >= SURE for v in now.values())}, {len(rank)} worth asking about')
    return saved


def test():
    """Hold back whole days, let him rate a share of each (the ones worth asking), guess the rest, and compare with his stars."""
    _, E, shoot, stars = photos(); k = stars > 0; E, shoot, stars = E[k], shoot[k], stars[k]
    days = np.random.default_rng(0).permutation(np.unique(shoot)); print(len(stars), 'rated photos from', len(days), 'days')
    for share in (0, .1, .2, .3):
        got = []
        for fold in np.array_split(days, 10):
            out = np.isin(shoot, fold); usual = habit(stars[~out])
            for d in fold:
                m = np.where(shoot == d)[0]; n = max(1, round(share * len(m))) if share else 0
                first = [i for i, _ in worth_asking(E[m], shoot[m], np.ones(len(m), bool), np.ones(len(m), bool))]; r = m[(first + [i for i in range(len(m)) if i not in first])[:n]]
                q = np.setdiff1d(m, r)
                if len(q): s, c = guess(odds(weights(E[q], E[r]), stars[r], usual)); got += zip(np.abs(s - stars[q]) <= 1, c, np.abs(3 - stars[q]) <= 1)
        hit, c, three = np.array(got, float).T; sure = c >= SURE
        print(f'{share:.0%} of each day rated: {hit.mean():.0%} of {len(hit)} within one star (always saying 3: {three.mean():.0%}); '
              + (f'sure of {sure.sum()}, right on {hit[sure].mean():.0%}' if sure.any() else 'sure of none'))


if __name__ == '__main__':
    if '--test' not in sys.argv: sys.exit(__doc__)
    test()
