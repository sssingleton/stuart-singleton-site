#!/usr/bin/env python3
"""Builds the catalog behind /music and /music/beats from Apple's public lookup API.

    python3 tools/music/build.py            (needs ffmpeg, Pillow and numpy)

Songs    tools/music/songs.json, edited by hand: each has its Apple track id and its credit.
Beats    every released Casein record on Apple Music, minus the vocal records that are songs.
         tools/music/beats.json, edited by hand: moods and BPM by title, and which photo a cover came from.
Streams  tools/music/streams.json, edited by hand: ids on TIDAL, Spotify, YouTube Music and Deezer.
Writes   music/songs.js, music/beats.js       titles, credits, colors, moods, links
         music/covers/<id>.webp, <id>-s.webp  600 px cover and 144 px thumbnail
         music/covers/<id>-m.webp             256 px cover for the wall of CDs (beats only)
         music/index.html, beats/index.html   the lists between the generated: marks
         music/levels/<trackId>.txt           20 frequency bands of the preview, 15 times a second

Only released records come back from Apple, so nothing unreleased can end up here.
The 30-second previews are never copied: the pages stream them from Apple. Files that already
exist are kept, so a rerun after a new release only fetches what is new.
"""
import colorsys, html, io, json, re, subprocess, sys, time, urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'music'
ARTIST = 1459657716                                  # Casein on Apple Music
VOCAL = re.compile(r'Hew G|Jyou|Goody|Abraysiv')     # vocal records: they live on /music
ROOM = {'Blackberry Rhino': 'ee8a78'}                  # picked by eye: the coral of the rhino's ear
NO_PLAYER = {'ditto', 'super moth pond'}             # link out only, no player here
AUDIO = 'https://audio-ssl.itunes.apple.com/itunes-assets/'
BANDS, FPS, RATE = 20, 15, 22050


def get(url, tries=4):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=40) as r:
                return r.read()
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(2 + 4 * i)


def lookup(ids, **kw):
    out = []
    for i in range(0, len(ids), 40):
        q = '&'.join([f"id={','.join(map(str, ids[i:i + 40]))}"] + [f'{k}={v}' for k, v in kw.items()])
        out += json.loads(get('https://itunes.apple.com/lookup?' + q))['results']
    return out


def clean(name):
    return re.sub(r' - (Single|EP)$', '', name).strip()


def names(r):
    return set(re.split(r', | & ', r['artistName']))    # "A & B" and "B & A" are the same credit


def link(url):
    return url.split('&uo=')[0].split('?uo=')[0]


def cover(cid, art, spine=None):
    big, small = OUT / 'covers' / f'{cid}.webp', OUT / 'covers' / f'{cid}-s.webp'
    if not (big.exists() and small.exists()):
        im = Image.open(io.BytesIO(get(re.sub(r'/\d+x\d+bb\.\w+$', '/600x600bb.jpg', art)))).convert('RGB')
        im.save(big, quality=80, method=6)
        im.resize((144, 144), Image.LANCZOS).save(small, quality=76, method=6)
    return palette(Image.open(big).convert('RGB'), spine)


def medium(cid):
    f = OUT / 'covers' / f'{cid}-m.webp'
    if not f.exists():
        Image.open(OUT / 'covers' / f'{cid}.webp').convert('RGB').resize((256, 256), Image.LANCZOS).save(f, quality=72, method=6)


HUES = [('red', 14), ('orange', 40), ('yellow', 68), ('green', 158), ('teal', 200), ('blue', 246), ('purple', 288), ('pink', 344), ('red', 361)]


def color(cid):
    """[name, place]: the color a person would file this cover under, and where it sits among its neighbors."""
    im = np.asarray(Image.open(OUT / 'covers' / f'{cid}.webp').convert('RGB').resize((64, 64), Image.LANCZOS)).reshape(-1, 3) / 255
    top, low = im.max(1), im.min(1)
    chroma = top - low
    if np.percentile(chroma, 88) < .13:
        return ['mono', round(float(top.mean()), 3)]
    hue = np.array([colorsys.rgb_to_hsv(*c)[0] * 360 for c in im])
    weight = chroma ** 1.5
    hist = np.histogram(hue, 72, (0, 360), weights=weight)[0]
    soft = sum(np.roll(hist, k) * w for k, w in ((-3, .3), (-2, .6), (-1, .9), (0, 1), (1, .9), (2, .6), (3, .3)))
    h = int(soft.argmax()) * 5 + 2.5
    name = next(n for n, end in HUES if h < end)
    return [name, round(((h + 16) % 360) + float(top.mean()), 2)]


def lum(c):
    v = [x / 12.92 if x <= .03928 else ((x + .055) / 1.055) ** 2.4 for x in c]
    return .2126 * v[0] + .7152 * v[1] + .0722 * v[2]


def hexed(c):
    return ''.join(f'{round(max(0, min(1, x)) * 255):02x}' for x in c)


def palette(im, spine=None):
    """[spine, ink on spine, room, ink on room]: spine is the cover's strongest color, room a pale tint of it.
    A song can name its spine color in songs.json, picked by eye from its cover, and then all four follow it."""
    if spine:
        c = tuple(int(spine[i:i + 2], 16) / 255 for i in (0, 2, 4))
        h, l, s = colorsys.rgb_to_hls(*c)
        return shades(c, h, s, max(c) - min(c))
    q = im.resize((80, 80), Image.LANCZOS).quantize(10, method=Image.MEDIANCUT)
    p = q.getpalette()
    best = None
    for n, i in q.getcolors():
        c = tuple(x / 255 for x in p[3 * i:3 * i + 3])
        h, l, s = colorsys.rgb_to_hls(*c)
        chroma = max(c) - min(c)
        score = (n / 6400) ** .5 * (.12 + chroma) * (1 if .12 < l < .93 else .45)
        if best is None or score > best[0]:
            best = (score, c, h, l, s, chroma)
    _, c, h, l, s, chroma = best
    return shades(c, h, s, chroma)


def shades(spine, h, s, chroma):
    c = spine
    ink = (.05, .05, .06) if lum(c) > .2 else (1, 1, 1)
    grey = chroma < .07
    room = colorsys.hls_to_rgb(h, .81, 0.06 if grey else min(.72, max(.3, s)))
    dark = colorsys.hls_to_rgb(h, .13, 0.05 if grey else .45)
    return [hexed(spine), hexed(ink), hexed(room), hexed(dark)]


def levels(tid, url):
    f = OUT / 'levels' / f'{tid}.txt'
    if f.exists():
        return
    pcm = subprocess.run(['ffmpeg', '-v', 'error', '-i', '-', '-ac', '1', '-ar', str(RATE), '-f', 's16le', '-'],
                         input=get(url), capture_output=True, check=True).stdout
    x = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
    size, hop = 2048, RATE // FPS
    n = max(1, (len(x) - size) // hop)
    win = np.hanning(size).astype(np.float32)
    edges = np.geomspace(45, 9000, BANDS + 1) * size / RATE
    out = np.zeros((n, BANDS), np.float32)
    for i in range(n):
        m = np.abs(np.fft.rfft(x[i * hop:i * hop + size] * win))
        for b in range(BANDS):
            lo = int(edges[b]); hi = max(lo + 1, int(edges[b + 1]))
            out[i, b] = m[lo:hi].mean()
    db = 20 * np.log10(out + 1e-4)
    top = np.percentile(db, 98, axis=0)              # each band against its own peaks, so all of them move
    v = np.clip((db - (top - 26)) / 26, 0, 1)
    d = np.round(v * 15).astype(int)
    f.write_text(''.join('0123456789abcdef'[k] for k in d.ravel()))


def page(f, **parts):
    if not f.exists():
        return
    t = f.read_text()
    for k, v in parts.items():
        t = re.sub(f'<!-- generated:{k} -->.*?<!-- /generated:{k} -->', lambda _: f'<!-- generated:{k} -->{v}<!-- /generated:{k} -->', t, flags=re.S)
    f.write_text(t)


def main():
    for d in ('covers', 'levels'):
        (OUT / d).mkdir(parents=True, exist_ok=True)
    pool = ThreadPoolExecutor(12)

    # Songs
    songs = json.loads((Path(__file__).parent / 'songs.json').read_text())
    by = {r.get('trackId'): r for r in lookup([s['apple'] for s in songs])}
    missing = [s['title'] for s in songs if s['apple'] not in by or 'previewUrl' not in by[s['apple']]]
    if missing:
        sys.exit(f'No Apple preview for: {missing}')
    # Singles are often reissued as the B-side of the next one, and that copy carries the next one's cover
    borrowed = [f"{s['title']} (its Apple id is the copy on {by[s['apple']]['collectionName']})" for s in songs
                if clean(by[s['apple']]['collectionName']).lower() != s['title'].lower() and not s.get('note')]
    if borrowed:
        sys.exit(f'Wrong cover, use the id from the song\'s own release: {borrowed}')
    pals = list(pool.map(lambda s: cover(by[s['apple']]['collectionId'], by[s['apple']]['artworkUrl100'], s.get('spine')), songs))
    rows = []
    for s, pal in zip(songs, pals):
        r = by[s['apple']]
        rows.append({k: v for k, v in dict(
            slug=s['slug'], t=s['title'], a=s['artist'], role=s['role'], d=s['date'], ms=r['trackTimeMillis'], id=s['apple'],
            img=r['collectionId'], c=pal, u=r['previewUrl'].replace(AUDIO, ''), apple=link(r['trackViewUrl']),
            sp=s.get('spotify'), yt=s.get('yt'), note=s.get('note')).items() if v})
    streams = json.loads((Path(__file__).parent / 'streams.json').read_text())
    for r in rows:
        r.update({k: v for k, v in zip(('td', 'ym', 'dz'), map(streams['songs'].get(r['slug'], {}).get, ('tidal', 'ytm', 'deezer'))) if v})
    prev = [(s['id'], AUDIO + s['u']) for s in rows]

    # Beats
    albums = [r for r in lookup([ARTIST], entity='album', limit=200) if r.get('wrapperType') == 'collection']
    albums = [a for a in albums if not VOCAL.search(a['artistName'])]
    tracks = {}
    for r in lookup([a['collectionId'] for a in albums], entity='song', limit=200):
        if r.get('wrapperType') == 'track':
            tracks.setdefault(r['collectionId'], []).append(r)
    albums.sort(key=lambda a: (a['releaseDate'], a['collectionId']), reverse=True)
    seen, recs = set(), []
    for a in albums:                                 # some 2019 singles are listed twice
        key = (clean(a['collectionName']).lower(), a['trackCount'])
        if key in seen or not tracks.get(a['collectionId']):
            continue
        seen.add(key); recs.append(a)
    pals = list(pool.map(lambda a: cover(a['collectionId'], a['artworkUrl100'], ROOM.get(clean(a['collectionName']))), recs))
    list(pool.map(lambda a: medium(a['collectionId']), recs))
    typed = json.loads((Path(__file__).parent / 'beats.json').read_text())
    known, labels = typed['beats'], typed['labels']
    canon, order, beats = {}, [], []                 # one entry per piece of music, however many records carry it
    for a, pal in zip(recs, pals):
        ids = []
        for t in sorted(tracks[a['collectionId']], key=lambda t: (t.get('discNumber', 1), t['trackNumber'])):
            k = t['trackName'].lower()
            if k not in canon:
                canon[k] = len(order)
                play = '' if k in NO_PLAYER else t.get('previewUrl', '').replace(AUDIO, '')
                order.append([t['trackId'], t['trackName'], t['trackTimeMillis'], play] + ([t['artistName']] if names(t) != names(a) else []))
                if play:
                    prev.append((t['trackId'], AUDIO + play))
            ids.append(canon[k])
        tags = [known[t] for t in dict.fromkeys(order[i][1].lower() for i in ids) if t in known]
        moods = [m for m, n in Counter(m for t in tags for m in t[1]).most_common() if n * 3 >= len(tags)]   # on a third of its tracks or more
        beats.append(dict(id=a['collectionId'], t=clean(a['collectionName']), a=a['artistName'], d=a['releaseDate'][:10], c=pal,
                          l=link(a['collectionViewUrl']).replace('https://music.apple.com/us/album/', ''), k=ids,
                          art=re.sub(r'^https://[^/]+/image/thumb/|/\d+x\d+bb\.\w+$', '', a['artworkUrl100']),
                          h=color(a['collectionId']), m=moods, b=next((t[0] for t in tags if t[0]), 0),
                          s=[streams['beats'].get(clean(a['collectionName']).lower(), {}).get(k, '') for k in ('tidal', 'spotify', 'ytm', 'deezer')]))
        if clean(a['collectionName']).lower() in labels:
            beats[-1]['lb'] = labels[clean(a['collectionName']).lower()]
    list(pool.map(lambda p: levels(*p), prev))

    js = lambda v: json.dumps(v, ensure_ascii=False, separators=(',', ':'))
    head = '// Generated by tools/music/build.py. Do not edit by hand.\n'
    (OUT / 'songs.js').write_text(head + 'window.SONGS=' + js(rows) + ';\nwindow.BEATS_INFO=' + js(
        dict(records=len(beats), tracks=len(order), imgs=[b['id'] for b in beats[:9]])) + ';\n')
    (OUT / 'beats.js').write_text(head + 'window.TRACKS=' + js(order) + ';\nwindow.RECORDS=' + js(beats) + ';\n')
    # Plain lists for search engines and for browsers without JavaScript
    e = lambda s: html.escape(s, quote=True)
    ld = lambda name, url, items: '<script type="application/ld+json">' + js({'@context': 'https://schema.org', '@type': 'CollectionPage', 'name': name, 'url': url,
        'author': {'@type': 'Person', 'name': 'Stuart Singleton', 'url': 'https://stuartsingleton.com/'},
        'mainEntity': {'@type': 'ItemList', 'numberOfItems': len(items), 'itemListElement': [{'@type': 'ListItem', 'position': i + 1, 'item': x} for i, x in enumerate(items)]}}) + '</script>'
    page(OUT / 'index.html', ld=ld('Songs written and produced by Stuart Singleton', 'https://stuartsingleton.com/music',
        [{'@type': 'MusicRecording', 'name': r['t'], 'byArtist': {'@type': 'MusicGroup', 'name': r['a']}, 'datePublished': r['d'], 'url': r['apple']} for r in rows]),
        list='<ol>' + ''.join(f'<li><a href="{e(r["apple"])}">{e(r["t"])}</a>, {e(r["a"])}. {e(r["role"])}. {r["d"][:4]}</li>' for r in rows) + '</ol>')
    album = 'https://music.apple.com/us/album/'
    page(OUT / 'beats' / 'index.html', ld=ld('Beats by Casein', 'https://stuartsingleton.com/music/beats',
        [{'@type': 'MusicAlbum', 'name': b['t'], 'byArtist': {'@type': 'MusicGroup', 'name': b['a']}, 'datePublished': b['d'], 'url': album + b['l']} for b in beats]),
        list='<ol>' + ''.join(f'<li><a href="{e(album + b["l"])}">{e(b["t"])}</a>, {e(b["a"])}. {b["d"][:4]}</li>' for b in beats) + '</ol>')

    keep = {f'{x}{s}.webp' for x in [r['img'] for r in rows] + [b['id'] for b in beats] for s in ('', '-s')} | {f'{b["id"]}-m.webp' for b in beats}
    for f in (OUT / 'covers').iterdir():
        if f.name not in keep:
            f.unlink()
    print(f'{len(rows)} songs, {len(beats)} records, {len(order)} beats, {sum(1 for o in order if not o[3])} without a player')


if __name__ == '__main__':
    main()
