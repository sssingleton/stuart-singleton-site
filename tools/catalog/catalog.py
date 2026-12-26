#!/usr/bin/env python3
"""The creative catalog from the command line. Plain Python, no packages, no AI.

  catalog.py lookup PH-0590 | 590 | DSCF7224 | "sunlit villas" | frameline | <instagram link>
  catalog.py check photo.jpg            is this photo or font already filed?
  catalog.py sync                       send only the posts that changed since the last sync
  catalog.py feedback PH-0590 good "love the light" [--with FN-0006]

Reads the token from ./token next to this file (never print it, never commit it).
"""
import csv, datetime, glob, hashlib, json, os, re, sys, time, urllib.error, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PHOTO = os.path.expanduser('~/Downloads/AI Projects/Photography')
SCRATCH = os.path.expanduser('~/Library/Application Support/claude-scratch')
API = 'https://zbcdeglxwrappriwpxwt.supabase.co/rest/v1/rpc/catalog_job'
KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpiY2RlZ2x4d3JhcHByaXdweHd0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM5MzcyODUsImV4cCI6MjA4OTUxMzI4NX0.IMGxd2IIRvVWgA441aLFtH2VujrZgVRehv2Hb2qNEus'  # the site's public key


def call(action, args):
    """One request. The website shares this database, so stop for now if it is slow to answer a question this small."""
    if action in ('sync', 'predictions', 'products') and not call.checked:
        t = time.time(); ask('ping', {})
        if time.time() - t > 2: sys.exit('database slow, stopping; the next run picks this up')
        call.checked = True
    return ask(action, args)


call.checked = False


def ask(action, args):
    token = os.environ.get('CATALOG_TOKEN') or open(os.path.join(HERE, 'token')).read().strip()
    req = urllib.request.Request(API, json.dumps({'p_token': token, 'p_action': action, 'p_args': args}).encode(),
                                 {'apikey': KEY, 'Authorization': 'Bearer ' + KEY, 'Content-Type': 'application/json'})
    try:
        return json.load(urllib.request.urlopen(req, timeout=120))
    except urllib.error.HTTPError as e:
        sys.exit(f'catalog said {e.code}: {e.read().decode()[:300]}')


# ---------- where each photo was used ----------

def link(url):
    """One form per post (/p/ opens reels too), so a reel seen by two sources counts once."""
    m = re.search(r'instagram\.com/(?:[^/]+/)?(?:p|reel|tv)/([\w-]+)', url or '')
    return f'https://www.instagram.com/p/{m[1]}/' if m else url


def ig_tracker():
    """Every @stuartsingleton.jpg post, matched to the library by picture (posted_tracker/run.sh)."""
    rows = []
    with open(PHOTO + '/Instagram Posts/already posted/already posted on IG.csv', newline='') as f:
        for r in csv.DictReader(f):
            asset = 'site:' + r['site_id'] if r['site_id'] else 'socials:' + r['file']
            for p in r['posts'].split(' | '):
                date, kind, url = p.split(' ')
                rows.append({'asset': asset, 'ref': link(url), 'state': 'posted', 'channel': 'instagram', 'account': '@stuartsingleton.jpg',
                             'kind': kind, 'date': date, 'url': link(url), 'evidence': 'picture match'})
    return rows


# Reel builders used made-up numbers for photos that weren't on the site yet. Those photos are on it now.
DSCF7 = dict(zip([7129, 7138, 7141, 7144, 7145, 7146, 7147, 7149, 7151, 7152, 7160, 7161, 7165, 7166, 7168, 7170, 7172, 7173, 7174, 7183, 7186, 7187, 7188],
                 [1181, 1182, 1183, 1184, 1185, 1186, 1187, 1188, 1189, 1190, 1191, 1192, 1194, 1195, 1197, 1199, 1201, 1202, 1203, 1204, 1205, 1206, 1207]))
DSCF4 = dict(zip([4080, 4081, 4082, 4083, 4084, 4085, 4086, 4088], range(1173, 1181)))
STACKS = {95001: [7129, 7138, 7145], 95002: [7161, 7165, 7168], 95003: [7146, 7152, 7170], 95004: [7186, 7187, 7172]}


def reel_photo(n):
    n = int(n)
    if n >= 980000: return [n - 980000]
    if n in STACKS: return [DSCF7[x] for x in STACKS[n]]
    if 97000 <= n < 98000: return [DSCF7.get(n - 90000)]
    if 96900 <= n < 97000: return [DSCF4.get(4000 + n % 100)]
    if 96000 <= n < 96900: return [DSCF7.get(n - 89000)]
    if 90000 <= n < 91000: return [DSCF4.get(n - 86000)]
    return [n] if n < 90000 else [None]


def reel_queue():
    """Trial reels, posted and planned, from the poster's own queue."""
    q = json.load(open(PHOTO + '/_trial-reels/queue/queue.json'))['items']
    media = json.load(open(PHOTO + '/_trial-reels/queue/reel_media.json'))
    rows, blank, odd = [], [], set()
    for i in q:
        if i['status'] not in ('posted', 'queued'): continue
        photos = (media.get(i['id']) or {}).get('photos')
        if not photos: blank.append(i['id']); continue
        done = i['status'] == 'posted'
        for n in photos:
            for s in reel_photo(n):
                if s is None: odd.add(str(n)); continue
                rows.append({'asset': f'site:{s}', 'ref': i['id'], 'state': 'posted' if done else 'planned', 'channel': 'instagram', 'account': '@stuartsingleton.jpg',
                             'kind': 'trial reel', 'date': central(i['posted_at'] if done and i.get('posted_at') else i['due_at']), 'url': link(i.get('permalink')) if done else None,
                             'evidence': i['concept'] + ', ' + i['variant']})
    if blank: print('reels with no photo list:', len(blank), ', '.join(blank))
    if odd: print('photo numbers nobody can place:', ', '.join(sorted(odd)))
    return rows


def central(ts):
    from zoneinfo import ZoneInfo
    return datetime.datetime.fromisoformat(re.sub(r'\+0000$', '+00:00', ts.replace('Z', '+00:00'))).astimezone(ZoneInfo('America/Chicago')).date().isoformat()


def feed_sets():
    """Planned feed posts: the dated folders in Instagram Posts/approved, matched by picture."""
    rows = []
    for _, rel, _, src, key, why, *_ in json.load(open(SCRATCH + '/ig-posted/classified_q.json')):
        m = re.match(r'(approved|needs approval)/((\d{4}-\d\d-\d\d) (\d{4}) [^/]+)/', rel)
        if not why or not m or '/_' in rel or not os.path.isdir(f'{PHOTO}/Instagram Posts/{m[1]}/{m[2]}'): continue
        rows.append({'asset': ('site:' if src == 'site' else 'socials:') + str(key), 'ref': m[2], 'state': 'planned', 'channel': 'instagram', 'account': '@stuartsingleton.jpg',
                     'kind': 'feed set', 'date': m[3], 'evidence': 'approved folder' if m[1] == 'approved' else 'waiting for approval'})
    return rows


def bluesky():
    """@stuartsingletonjpg on Bluesky, posted and planned, from its poster's queue (site photo ids or file names)."""
    rows = []
    for i in json.load(open(PHOTO + '/_bluesky/queue.json'))['items']:
        if i['status'] not in ('posted', 'approved'): continue
        done = i['status'] == 'posted'
        for p in i['photo_ids']:
            rows.append({'asset': f'site:{p}' if p.isdigit() else f'socials:{p}', 'ref': 'bluesky ' + i['id'], 'state': 'posted' if done else 'planned',
                         'channel': 'bluesky', 'account': '@stuartsingletonjpg.bsky.social', 'kind': 'photo post',
                         'date': i.get('posted_on') if done else i['date'], 'url': i.get('link'), 'evidence': i['title']})
    return rows


def site_fonts():
    """Pages of stuartsingleton.com whose headings use our own face, from the local copy of the site's code."""
    root = os.environ.get('SITE_CODE') or next((d for d in glob.glob(os.path.expanduser('~/Downloads/AI Projects/StuartSingleton.com/Site Code/*'))
                                                if os.path.exists(d + '/type/sss-display/sss-display.css')), None)
    if not root: raise OSError('no local copy of the site code')
    rows = []
    for f in sorted(glob.glob(root + '/*.html') + glob.glob(root + '/guides/*.html') + glob.glob(root + '/labs/*/index.html')):
        html = open(f, encoding='utf8', errors='replace').read()
        if 'sss-display.css' not in html: continue
        page = '/' + re.sub(r'(index)?\.html$', '', os.path.relpath(f, root))
        for face in {m or ' Cut' for m in re.findall(r"SSS Display( Cut| Split| Triple)?'", html)}:
            rows.append({'asset': 'font:SSS Display' + face, 'ref': 'site ' + page, 'state': 'posted', 'channel': 'website', 'account': 'stuartsingleton.com',
                         'kind': 'page headings', 'date': '2026-12-19', 'url': 'https://stuartsingleton.com' + page, 'evidence': 'page code; date is when the face went on the site'})
    return rows


def same_photo(rows):
    """The socials folder holds copies of site photos. Use the site photo when the pictures agree."""
    lib = {(r[0], str(r[1])): r for r in json.load(open(SCRATCH + '/ig-posted/h_lib.json')) if 'err' not in r[3]}
    names = {}
    for (src, key), r in lib.items():
        if src == 'site' and r[2].get('source_filename'): names.setdefault(r[2]['source_filename'].lower(), []).append(key)
    far = lambda a, b: min(bin(x ^ y).count('1') for x in a.values() for y in b.values())
    for r in rows:
        if not r['asset'].startswith('socials:'): continue
        f = r['asset'][8:]; me = lib.get(('soc', f))
        hits = [k for k in names.get(f.lower(), []) if me and far(me[3], lib[('site', k)][3]) <= 40]
        if hits: r['asset'] = 'site:' + hits[0]
    return rows


def save(path, text):
    with open(path + '.new', 'w') as f: f.write(text)
    os.replace(path + '.new', path)


def sync(retry=False):
    """Compare each source with what was last sent, kept in sent.json, and send only the difference.
    Posts of something not filed yet wait under 'waiting' and are sent again when a photo is added (retry)."""
    bad, memo = 0, os.path.join(HERE, 'sent.json')
    try: sent = json.load(open(memo))
    except (OSError, ValueError): sent = {}  # first run, or a damaged file: send whole lists; the database only writes what differs
    if retry and sent: sent['retry'] = [s for s in sent if s not in ('waiting', 'retry')]; save(memo, json.dumps(sent))  # kept per source until its sync succeeds
    for source, rows in (('ig-tracker', ig_tracker), ('reel-queue', reel_queue), ('feed-sets', feed_sets), ('bluesky', bluesky), ('site-fonts', site_fonts)):
        try:
            now = {}; retry = source in sent.get('retry', [])
            for r in sorted(same_photo(rows()), key=lambda r: json.dumps(r, sort_keys=True)): now.setdefault(r['asset'] + '\t' + r['ref'], r)
            if source in sent:
                old = {k: r for k, r in sent[source].items() if not (retry and k in sent.get('waiting', {}).get(source, []))}
                change = {'changed': [r for k, r in now.items() if old.get(k) != r], 'gone': [{'asset': r['asset'], 'ref': r['ref']} for k, r in old.items() if k not in now]}
                if not change['changed'] and not change['gone']:
                    if retry: sent['retry'].remove(source); save(memo, json.dumps(sent))
                    print(source, 'nothing new'); continue
            else: change = list(now.values())
            out = call('sync', {'source': source, 'rows': change})
            if 'error' not in out:
                lost = set(out.get('unknown_assets') or []); before = [] if retry or source not in sent else sent.get('waiting', {}).get(source, [])
                sent.setdefault('waiting', {})[source] = [k for k, r in now.items() if r['asset'] in lost or k in before]
                if retry: sent['retry'].remove(source)
                sent[source] = now; save(memo, json.dumps(sent))
        except (Exception, SystemExit) as e:  # one broken source never stops the others
            out = {'error': repr(e)}
        bad += 'error' in out
        print(source, json.dumps(out))
    return bad


# ---------- the door ----------

def check(path):
    data = open(path, 'rb').read()
    return call('check', {'kind': 'font' if path.lower().endswith(('.otf', '.ttf')) else 'photo', 'sha256': hashlib.sha256(data).hexdigest(),
                          'filename': os.path.basename(path)})


if __name__ == '__main__':
    a = sys.argv[1:]
    if not a or a[0] not in ('lookup', 'check', 'sync', 'feedback'): sys.exit(__doc__)
    if a[0] == 'sync': sys.exit(sync(retry=True))
    if a[0] == 'lookup': print(json.dumps(call('lookup', {'q': ' '.join(a[1:])}), indent=1, ensure_ascii=False))
    if a[0] == 'check': print(json.dumps(check(a[1]), indent=1))
    if a[0] == 'feedback':
        w = a.pop(a.index('--with') + 1) if '--with' in a else None
        a = [x for x in a if x != '--with']
        print(call('feedback', {'id': a[1], 'verdict': a[2], 'note': a[3] if len(a) > 3 else None, 'with': w}))
