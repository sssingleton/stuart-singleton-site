#!/usr/bin/env python3
"""Bring the catalog up to date with what is new, and nothing else.

Runs when something happens: the reel queue, the Bluesky queue, the feed folders or the photo drop log changes (launchd
watches them). Instagram and the site can't tell this Mac that something was added, so each run also asks each of them one
small question, "anything after the last one I have?". With nothing new it writes nothing but a line in its log.

  update.py
Saved work is in claude-scratch/ig-posted (every Instagram slide and library photo, fingerprinted once) and next to this
file. The matching itself is posted_tracker's own, given only the new pictures.
"""
import fcntl, json, os, pickle, shutil, subprocess, sys, urllib.parse, urllib.request
import concurrent.futures as cf
import numpy as np
from PIL import Image
import catalog
import fit
import second

TOOLS = catalog.PHOTO + '/_instagram/posted_tracker'
KEPT = catalog.SCRATCH + '/ig-posted/'
sys.path.insert(1, TOOLS)
import build  # noqa: E402  posted_tracker/build.py


def read(name, default=None):
    try: return json.load(open(KEPT + name)) if name.endswith('.json') else pickle.load(open(KEPT + name, 'rb'))
    except FileNotFoundError:
        if default is None: raise
        return default


DUE = KEPT + 'report_due'  # present from the first change until the tracker's report is rebuilt, even if a run is cut short


def write(name, data, folder=KEPT):
    if folder == KEPT and name in ('classified.json', 'classified_q.json', 'h_lib.json'): open(DUE, 'w').close()
    with open(folder + name + '.new', 'w' if name.endswith('.json') else 'wb') as f: (json if name.endswith('.json') else pickle).dump(data, f)
    os.replace(folder + name + '.new', folder + name)


def small(im, size, mode):
    im = im.convert(mode); im.thumbnail((size, size), Image.LANCZOS); return np.asarray(im, dtype=np.float32)


def give_up(key):
    """Count a failed read. A picture is tried on five runs before it is left for good."""
    t = read('tries.json', {}); k = json.dumps(key); t[k] = t.get(k, 0) + 1; write('tries.json', t); return t[k] >= 5


def look(source, variants=False):
    """(fingerprints, gray thumbnail, color thumbnail, size) of one picture, or None if it can't be read."""
    try: im = build.open_small(build.get(source) if source.startswith('http') else source)
    except Exception as e: print('  could not read a picture:', type(e).__name__); return None
    return build.hashes(im, variants), small(im, 128, 'L'), small(im, 64, 'RGB'), list(im.size)


def shortlisted(seen, lib, new, top=40):
    """The slides that have one of the new photos among their `top` nearest in the whole library, the same shortlist
    verify.py starts from. A new photo must beat the library, not just be the only one on offer."""
    rows = [r for r in lib + new if 'err' not in r[3]]; fresh = {(r[0], r[1]) for r in new}
    bits = lambda v: np.frombuffer(int(v).to_bytes(32, 'big'), np.uint8)
    all_ = np.stack([bits(v) for r in rows for v in r[3].values()]); start = np.cumsum([0] + [len(r[3]) for r in rows[:-1]])
    ones = np.array([bin(i).count('1') for i in range(256)], np.uint8)
    out = {}
    for k, (mt, l) in seen.items():
        d = np.minimum.reduceat(ones[all_ ^ bits(l[0]['full'])].sum(1, dtype=np.int32), start)
        if any((rows[j][0], rows[j][1]) in fresh for j in np.argsort(d, kind='stable')[:top]): out[k] = (mt, l)
    return out


def match(seen, added=()):
    """posted_tracker's matcher, for {key: (type, look)} against the whole library, plus rows not saved in it yet."""
    if not seen: return []
    home = os.path.join(catalog.HERE, 'match-tmp'); box = home + '/Library/Application Support/claude-scratch/ig-posted/'
    shutil.rmtree(home, ignore_errors=True); os.makedirs(box)
    try:
        write('h_new.json', [[*k, mt, l[0]] for k, (mt, l) in seen.items()], box)
        write('thumbs_new.pkl', {k: l[1] for k, (_, l) in seen.items()}, box); write('cthumbs_new.pkl', {k: l[2] for k, (_, l) in seen.items()}, box)
        if not added:
            for f in ('h_lib.json', 'thumbs_lib.pkl', 'cthumbs_lib.pkl'): os.symlink(KEPT + f, box + f)
        else:
            write('h_lib.json', read('h_lib.json') + [r for r, _ in added], box)
            for name, i in (('thumbs_lib.pkl', 1), ('cthumbs_lib.pkl', 2)): write(name, {**read(name), **{(r[0], r[1]): l[i] for r, l in added}}, box)
        for step in (['verify.py', '40'], ['classify.py']):
            subprocess.run([sys.executable, os.path.join(TOOLS, step[0]), *step[1:]], env={**os.environ, 'HOME': home, 'Q': 'new'}, check=True, stdout=subprocess.DEVNULL)
        return json.load(open(box + 'classified_new.json'))
    finally: shutil.rmtree(home, ignore_errors=True)


def settle(rows, gray, more=None):
    """The second look at new matches: borders cut off, nearly blank photos and slides of text sorted out (second.py)."""
    if not rows: return rows
    return second.check(rows, gray, {**read('thumbs_lib.pkl'), **(more or {})}, {tuple(k): tuple(v) if v else None for k, v in read('by_eye.json', [])})


def instagram():
    """Posts newer than the newest one on file. Returns the slides not matched yet, as {(post, slide): (type, link)}."""
    have = read('ig_media.json', []); known = {p['id'] for p in have}; e = build.env(); fresh = []
    url = f"https://graph.facebook.com/v26.0/{e['IG_USER_ID']}/media?" + urllib.parse.urlencode({'limit': 25, 'access_token': e['IG_TOKEN'],
        'fields': 'id,caption,media_type,media_product_type,permalink,timestamp,thumbnail_url,media_url,children{id,media_type,media_url,thumbnail_url}'})
    while url:
        d = json.loads(build.get(url)); page = [p for p in d.get('data', []) if p['id'] not in known]; fresh += page
        url = d.get('paging', {}).get('next') if page and len(page) == len(d['data']) else None  # reached one we have: stop
    if fresh: write('ig_media.json', fresh + have)
    done = {(r[0], r[1]) for r in read('classified.json')} | {tuple(k) for k in read('unreadable.json', [])}  # unreadable: tried five times
    slides = {}
    for p in fresh + have:
        for i, c in enumerate((p.get('children') or {}).get('data') or [p]):
            link = c.get('media_url') if c.get('media_type') == 'IMAGE' else c.get('thumbnail_url')
            if link and (p['id'], i) not in done: slides[(p['id'], i)] = (c.get('media_type'), link)
    print('Instagram:', len(fresh), 'new posts,', len(slides), 'slides to match')
    return slides


def library(added):
    """Photos added to the site: fingerprint each once, then see if any Instagram slide without a match is one of them."""
    lib = read('h_lib.json'); known = {str(r[1]) for r in lib if r[0] == 'site'}; new = []
    for p in added:
        if str(p['id']) in known: continue
        link = p['src'].replace('/object/public/', '/render/image/public/') + ('?width=500&quality=80' if '/object/public/' in p['src'] else '')
        l = look(link, True)
        new.append((['site', p['id'], p, l[0] if l else {'err': 'unreadable'}, l[3] if l else None], l))
    new = [(r, l) for r, l in new if l or give_up(['site', r[1]])]
    if not new: return 0
    ok = [(r, l) for r, l in new if l]
    if ok:
        gray, color, cls = read('thumbs_ig.pkl'), read('cthumbs_ig.pkl'), read('classified.json')
        prints = {(h[0], h[1]): h for h in read('h_ig.json')}
        loose = {(r[0], r[1]): (r[2], (prints[(r[0], r[1])][3], gray[(r[0], r[1])], color[(r[0], r[1])])) for r in cls
                 if not r[5] and gray.get((r[0], r[1])) is not None and 'err' not in prints.get((r[0], r[1]), [0, 0, 0, {'err': 1}])[3]}
        ids = {(r[0], r[1]) for r, _ in ok}
        found = {(r[0], r[1]): r for r in match(shortlisted(loose, lib, [r for r, _ in ok]), ok) if r[5] == 'strong' and (r[3], r[4]) in ids}  # color alone is too weak to reopen an old slide
        # slides with a border hide from the matcher: any that fit a new photo get the second look, against the whole library
        keys = [k for k in loose if k not in found]; near = second.scores([gray[k] for k in keys], [l[1] for _, l in ok]) if keys else []
        maybe = {k for k, f in zip(keys, near) if f.max() >= min(second.FOUND.values())}; more = {('site', r[1]): l[1] for r, l in ok}
        again = [found.get((r[0], r[1]), r) for r in cls if (r[0], r[1]) in found or (r[0], r[1]) in maybe]
        found = {(r[0], r[1]): r for r in settle(again, gray, more) if r[5] and (r[3], r[4]) in ids}
        if found: write('classified.json', [found.get((r[0], r[1]), r) for r in cls])
        print('Library:', len(new), 'photos added,', len(found), 'older Instagram slides turn out to be one of them')
        for name, i in (('thumbs_lib.pkl', 1), ('cthumbs_lib.pkl', 2)): d = read(name); d.update({('site', r[1]): l[i] for r, l in ok}); write(name, d)
    write('h_lib.json', lib + [r for r, _ in new])  # last, so a run cut short does these photos again
    missed = [p['id'] for p in added if str(p['id']) not in known | {str(r[1]) for r, _ in new}]
    if missed: print('  will try again next run:', missed)
    return len(new)


def bookmarks():
    """Score photos for bookmarks once each. The list of ones done is never rebuilt from nothing: sending them all again
    would replace the crops set by eye."""
    done = read('bookmark_scored.json')
    if not {r[1] for r in read('h_lib.json') if r[0] == 'site' and 'err' not in r[3]} - set(done): return
    now = fit.new(read('thumbs_lib.pkl'), read('cthumbs_lib.pkl'), set(done))
    if now: write('bookmark_scored.json', done + now)


def file_slides(slides):
    """Fingerprint new Instagram slides once, match them to the library and keep both."""
    with cf.ThreadPoolExecutor(6) as pool: looks = dict(zip(slides, pool.map(lambda s: look(s[1]), slides.values())))
    bad = [list(k) for k, l in looks.items() if l is None and give_up(list(k))]; ok = {k: (slides[k][0], l) for k, l in looks.items() if l}
    found = settle(match(ok), {k: l[1] for k, (_, l) in ok.items()})
    if ok:
        write('h_ig.json', [h for h in read('h_ig.json') if (h[0], h[1]) not in ok] + [[*k, mt, l[0]] for k, (mt, l) in ok.items()])
        for name, i in (('thumbs_ig.pkl', 1), ('cthumbs_ig.pkl', 2)): d = read(name); d.update({k: l[i] for k, (_, l) in ok.items()}); write(name, d)
        write('classified.json', read('classified.json') + found)
    if bad: write('unreadable.json', read('unreadable.json', []) + bad)
    print('  matched', sum(1 for r in found if r[5]), 'of', len(slides)); return len(slides)


def feed_folders():
    """New or replaced slides in the feed folders (approved, waiting, inbox), matched once each."""
    top = catalog.PHOTO + '/Instagram Posts'; now = {}
    for d in ('approved', 'needs approval', 'needs Stuart re-edit', 'inbox'):
        for at, _, files in os.walk(f'{top}/{d}'):
            for f in files:
                rel = os.path.relpath(os.path.join(at, f), top)
                if f.startswith('.') or not f.lower().endswith(('.jpg', '.jpeg')) or '/_before-edit/' in rel or '/_edits/' in rel: continue
                st = os.stat(os.path.join(at, f)); now[rel] = [st.st_size, int(st.st_mtime)]
    cls = read('classified_q.json', []); seen = read('feed_files.json', {})
    if not seen: done = {r[1] for r in cls}; when = os.path.getmtime(KEPT + 'classified_q.json') if cls else 0; seen = {k: v for k, v in now.items() if k in done and v[1] <= when}
    todo = {('set', rel): f'{top}/{rel}' for rel, v in now.items() if seen.get(rel) != v}
    if not todo and set(seen) == set(now): print('Feed folders: nothing new'); return 0
    looks = {k: look(p) for k, p in todo.items()}
    found = settle(match({k: ('IMAGE', l) for k, l in looks.items() if l}), {k: l[1] for k, l in looks.items() if l})
    for k, l in looks.items():
        if l is None and not give_up([k[1], now[k[1]]]): del now[k[1]]  # not noted as seen, so the next run tries it again
    write('classified_q.json', [r for r in cls if os.path.exists(f'{top}/{r[1]}') and ('set', r[1]) not in todo] + found); write('feed_files.json', now)
    print('Feed folders:', len(todo), 'new or changed slides,', len(set(seen) - set(now)), 'gone'); return 1


def main():
    bad = 0
    lock = open(os.path.join(catalog.HERE, '.lock'), 'w'); fcntl.flock(lock, fcntl.LOCK_EX)  # one run at a time
    def step(f, *a):
        nonlocal bad
        try: return f(*a)
        except (Exception, SystemExit) as e: bad = 1; print(f'{f.__name__} failed: {type(e).__name__}: {str(e).split("access_token")[0][:200]}')
    import learn
    t = step(learn.taste)
    # every photo up to `after` is fingerprinted; ones still failing are asked for again
    def last():
        have = sorted(r[1] for r in read('h_lib.json') if r[0] == 'site'); waiting = [json.loads(k)[1] for k in read('tries.json', {}) if json.loads(k)[0] == 'site']
        return min([have[-1]] + [i - 1 for i in waiting if i not in set(have)])
    after = step(last); want = {'after': after} if after else {}
    if t: want.update(model=learn.method(t), taught=t['taught'])
    todo = step(ask, want) or {}
    if todo.get('no_fingerprint') and step(fill, todo['no_fingerprint']): todo = step(ask, want) or todo
    added = step(library, todo['added']) if todo.get('added') else 0
    slides = step(instagram)
    if slides: step(file_slides, slides)
    step(feed_folders)
    if os.path.exists(DUE) and step(report): os.remove(DUE)
    bad |= bool(step(catalog.sync, bool(added)))
    step(bookmarks)
    if t and todo.get('rated_since', 0) >= learn.ENOUGH:
        def again(): n = learn.teach(t['version'] + 1); learn.keep(n); return n
        t = step(again) or t; todo = step(ask, {'model': learn.method(t)}) or {}
    print('Predicted ratings:', step(learn.new, todo['guess'], t) if t and todo.get('guess') else 'nothing new')
    return bad


def ask(want):
    out = catalog.call('todo', want)
    if 'error' in out: raise RuntimeError(out['error'])
    return out


def report():
    subprocess.run([sys.executable, TOOLS + '/report.py'], check=True, stdout=subprocess.DEVNULL); return True


def fill(n):
    """Photos added or swapped in mr.manager have no fingerprint. The photo drop's own filler makes it, so all are made alike."""
    token = subprocess.run(['security', 'find-generic-password', '-s', 'photo-drop-token', '-w'], capture_output=True, text=True, check=True).stdout.strip()
    req = urllib.request.Request(catalog.API.split('/rest/')[0] + '/functions/v1/photo-drop-intake', json.dumps({'fill_hashes': min(n, 80)}).encode(), {'Content-Type': 'application/json', 'x-drop-token': token})
    out = json.load(urllib.request.urlopen(req, timeout=140)); print('Fingerprints:', out.get('filled'), 'made,', out.get('left'), 'left'); return out.get('filled')


if __name__ == '__main__': sys.exit(main())
