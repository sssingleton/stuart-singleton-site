#!/usr/bin/env python3
"""Builds labs/photo-web/web.json: how alike the photos are, and the starting map.

Input:  gallery.json (public photos) and an export of photo_smart_tags (internal, never committed):
        select json_agg(json_build_array(s.photo_id, s.subjects, s.setting, s.mood, s.light, s.series,
          s.style, s.keywords, s.palette, s.brightness, s.saturation, s.warmth))
        from photo_smart_tags s join photos p on p.id = s.photo_id where not p.hidden
Output: ids, a small number vector per photo (place, subject, colour, mood), broad filter groups and the map.
        The smart tag words themselves are not written out. Places come from public tags and titles only.

Usage:  pip install numpy scipy scikit-learn && python3 build.py smart-tags.json
"""
import base64, json, re, sys
from pathlib import Path
import numpy as np
from scipy.ndimage import gaussian_filter
from scipy.optimize import linear_sum_assignment
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import TfidfVectorizer

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'labs/photo-web/web.json'
THRESH = .86  # how alike two photos must be to share a tile
smart = {r[0]: r for r in json.loads(Path(sys.argv[1]).read_text())}
gallery = json.loads((ROOT / 'gallery.json').read_text())
photos = [p for p in gallery['photos'] if p['id'] in smart]
N = len(photos)
ptags = [[t.strip().lower() for t in p.get('tags', '').split(',') if t.strip()] for p in photos]

# ── places: public tags, plus the place named in the public title ──
html = (ROOT / 'index.html').read_text()
places = re.findall(r"'([^']+)'", re.search(r"key: 'places'.*?tags: \[([^\]]*)\]", html)[1])
places = [p.lower() for p in places if p.lower() not in ('travel',)] + ['tennessee', 'vermont']
UP = {'france': ['europe'], 'london': ['europe'], 'puerto rico': [], 'san juan': ['puerto rico'], 'nashville': ['tennessee'],
      'franklin': ['tennessee'], 'brentwood': ['tennessee'], 'lexington': ['kentucky'], 'abingdon': ['virginia'], 'destin': ['florida'],
      '30a': ['florida'], 'jfk': ['new york']}
for t in ('paris', 'versailles', 'eze', 'cannes', 'nice', 'beaulieu sur mer', 'villefranche sur mer', 'saint jean cap ferrat', 'saint paul de vence'):
    UP[t] = ['france', 'europe']
UP['monaco'] = ['europe']; UP['monte carlo'] = ['monaco', 'europe']
def place_set(i):
    title = ' ' + re.sub(r'[^a-z0-9]+', ' ', photos[i].get('title', '').lower().replace('èze', 'eze')) + ' '
    s = {t for t in places if t in ptags[i] or (t not in ('nice',) and f' {t} ' in title)}
    for t in list(s): s.update(UP.get(t, []))
    return s
where = [place_set(i) for i in range(N)]

# ── vectors ──
def words(i, cols): return [w.lower() for c in cols for w in (smart[photos[i]['id']][c] or [])]
def text_vec(docs, dims):
    # whole phrases plus their single words, so "blue door" still meets "red door"
    split = lambda d: d + [w for t in d if ' ' in t for w in t.split() if len(w) > 2]
    x = TfidfVectorizer(analyzer=split, min_df=2, sublinear_tf=True).fit_transform(docs)
    v = TruncatedSVD(dims, random_state=7).fit_transform(x)
    return v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-6)

subject = text_vec([words(i, (1, 2, 5, 7)) + ptags[i] for i in range(N)], 28)
mood = text_vec([words(i, (3, 4, 6)) for i in range(N)], 12)

def lab(hexes):
    c = np.array([[int(h[k:k + 2], 16) for k in (1, 3, 5)] for h in hexes]) / 255
    c = np.where(c > .04045, ((c + .055) / 1.055) ** 2.4, c / 12.92)
    xyz = c @ np.array([[.4124, .2126, .0193], [.3576, .7152, .1192], [.1805, .0722, .9505]]) / [.9505, 1, 1.089]
    f = np.where(xyz > .008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[:, 1] - 16, 500 * (f[:, 0] - f[:, 1]), 200 * (f[:, 1] - f[:, 2])], 1)

SWATCH = {'red': 32, 'orange': 62, 'yellow': 88, 'green': 125, 'teal': 205, 'blue': 270, 'purple': 312, 'pink': 355}
anchors = np.array([[l, r * np.cos(a), r * np.sin(a)] for l in (15, 40, 65, 90) for r, n in ((0, 1), (22, 6), (55, 8)) for a in 2 * np.pi * np.arange(n) / n])
raw, tint, hues, mean = [], [], [], []
for p in photos:
    pal = smart[p['id']][8] or [{'hex': '#808080', 'pct': 100}]
    L, w = lab([c['hex'] for c in pal]), np.array([c['pct'] for c in pal]) / 100
    k = np.exp(-((L[:, None] - anchors[None]) ** 2 * [.5, 1, 1]).sum(-1) / (2 * 16 ** 2))
    raw.append((w[:, None] * k / k.sum(1, keepdims=True)).sum(0) ** .5)
    mean.append((L * w[:, None]).sum(0) / w.sum())
    chroma = np.hypot(L[:, 1], L[:, 2])
    tint.append(pal[int(np.argmax(w * (1 + chroma / 25)))]['hex'])
    hue = np.degrees(np.arctan2(L[:, 2], L[:, 1])) % 360
    near = np.array([[abs((x - h + 180) % 360 - 180) for h in SWATCH.values()] for x in hue]).argmin(1)
    got = {n: float(w[(chroma > 15) & (near == k)].sum()) for k, n in enumerate(SWATCH)}
    hues.append({n for n, v in got.items() if v >= .24})
raw = np.array(raw); raw -= raw.mean(0)
colour = TruncatedSVD(12, random_state=7).fit_transform(raw)
colour /= np.maximum(np.linalg.norm(colour, axis=1, keepdims=True), 1e-6)

names = sorted({t for s in where for t in s})
freq = {t: sum(t in s for s in where) for t in names}
place = np.array([[(np.log(1 + N / freq[t]) if t in s else 0) for t in names] for s in where])
place /= np.maximum(np.linalg.norm(place, axis=1, keepdims=True), 1e-6)

# ── broad groups for the filter bar ──
def has(i, *ws):
    pool = ' | '.join(words(i, (1, 2, 5, 6)) + ptags[i])
    return any(re.search(r'\b' + w + r'\b', pool) for w in ws)
bw = [('black & white' in ptags[i]) or (smart[photos[i]['id']][10] or 0) <= 2 for i in range(N)]
SUBJECT = {
    'flowers': ('flowers?', 'blossoms?', 'blooms?', 'roses?', 'tulips?', 'petals?'), 'trees': ('trees?', 'forest', 'woods'),
    'water': ('water', 'ocean', 'sea', 'river', 'lake', 'waves?', 'beach', 'pond'), 'city': ('city', 'street', 'downtown', 'skyline', 'storefronts?', 'alley'),
    'architecture': ('architecture', 'facade', 'buildings?', 'church', 'cathedral'), 'windows & doors': ('windows?', 'doors?', 'windows and doors', 'shutters'),
    'reflections': ('reflections?', 'puddle'), 'night': ('night', 'nightlife'), 'long exposure': ('long exposure', 'light trails?', 'motion blur'),
    'live music': ('live music', 'concert', 'stage', 'guitar', 'musician'), 'cars': ('cars?', 'truck', 'vehicles?'), 'animals': ('animals?', 'wildlife', 'birds?', 'cats?', 'dogs?', 'deer', 'horses?'),
    'winter': ('snow', 'winter', 'ice'),
}
groups = {'place': {}, 'subject': {}, 'color': {}}
for t in names:
    m = [i for i in range(N) if t in where[i]]
    if len(m) >= 5 and t != 'europe': groups['place'][t] = m
for t, ws in SUBJECT.items(): groups['subject'][t] = [i for i in range(N) if has(i, *ws)]
for t in SWATCH: groups['color'][t] = [i for i in range(N) if t in hues[i] and not bw[i]]
groups['color']['black & white'] = [i for i in range(N) if bw[i]]

# ── stacks: near-repeats (bursts, one print set) share one tile, led by the best-ranked photo ──
rank = {pid: k for k, pid in enumerate(gallery['order'])}
in_set = {}
for st in gallery['sets']:
    for pid in st['photo_ids']: in_set.setdefault(pid, st['slug'])
alike = .42 * subject @ subject.T + .33 * colour @ colour.T + .25 * mood @ mood.T
leads, stacks = [], {}
for i in sorted(range(N), key=lambda i: rank.get(photos[i]['id'], 1e9)):
    slug = in_set.get(photos[i]['id'])
    best = max(leads, key=lambda j: alike[i, j] + (.2 if slug and slug == in_set.get(photos[j]['id']) else 0), default=None)
    if best is not None and bw[i] == bw[best] and where[i] - {'europe'} <= where[best] | where[i] & where[best] | (where[i] if not where[best] else set()):
        if alike[i, best] + (.2 if slug and slug == in_set.get(photos[best]['id']) else 0) > THRESH:
            stacks[best].append(i); continue
    leads.append(i); stacks[i] = []
M = len(leads)

# ── starting map: a self-sorting map on a grid whose edges wrap, so it never ends ──
COLS, ROWS = min(((c, -(-M // c)) for c in range(28, 60, 2)), key=lambda g: (g[0] * g[1] - M) / 20 + abs(g[0] / g[1] - 1) * 4)
cells = COLS * ROWS
feat = np.hstack([colour * 1.05, np.array(mean) / 100 * .9, subject * .8, place * .45, mood * .35, np.array(bw)[:, None] * .5])
feat = np.vstack([feat[leads], np.tile(feat.mean(0), (cells - M, 1))])
rng = np.random.default_rng(7)
grid = rng.permutation(cells)
radius = COLS / 3
while radius > .6:
    m = feat[grid].reshape(ROWS, COLS, -1)
    m = gaussian_filter(m, (radius, radius, 0), mode='wrap').reshape(cells, -1)
    m = (m - m.mean(0)) / (m.std() + 1e-9) * feat.std()
    cost = (feat ** 2).sum(1)[:, None] + (m ** 2).sum(1)[None] - 2 * feat @ m.T
    cost[M:] = 0
    who, cell = linear_sum_assignment(cost)
    grid[cell] = who
    radius *= .86
grid = np.array([leads[g] if g < M else -1 for g in grid])

# Opening spot: a well-ranked photo where the photos around it are bright and varied in colour.
L3, g2 = np.array(mean), grid.reshape(ROWS, COLS)
def spot(k):
    y, x = divmod(k, COLS)
    around = [g for g in (g2[(y + j) % ROWS, (x + i) % COLS] for j in range(-3, 4) for i in range(-3, 4)) if g >= 0]
    c = L3[around]
    return c[:, 1:].std(0).sum() + .4 * min(c[:, 0].mean(), 55) + .6 * (len(around) - 49) - .04 * rank.get(photos[grid[k]]['id'], 999)
start = max((k for k in range(cells) if grid[k] >= 0), key=spot)

def pack(v): return base64.b64encode(np.clip(np.round(v * 127), -127, 127).astype(np.int8).tobytes()).decode()
OUT.write_text(json.dumps({
    'ids': [p['id'] for p in photos], 'tint': ''.join(t[1:] for t in tint), 'cols': COLS, 'rows': ROWS, 'grid': grid.tolist(), 'start': int(start),
    'vec': {'place': [place.shape[1], pack(place)], 'subject': [28, pack(subject)], 'color': [12, pack(colour)], 'mood': [12, pack(mood)]},
    'bw': [i for i in range(N) if bw[i]], 'groups': groups,
    'stacks': [[i, *m] for i, m in stacks.items() if m],
}, separators=(',', ':')) + '\n')
print(f'{N} photos in {M} tiles on {COLS}x{ROWS}, {sum(not w for w in where)} without a place')
for k, g in groups.items(): print(k, {t: len(m) for t, m in g.items()})
