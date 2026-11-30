# Builds /3d (unlisted 3D Designs preview). Run: python3 _3d_build/generate-3d-pages.py
# Edit DESIGNS / PROFILES, then re-run. Add a design's model links as links=dict(printables='...', thangs='...', makerworld='...').
import os, html, json
ROOT=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','3d')
os.makedirs(ROOT+'/img',exist_ok=True)
SITE='https://stuartsingleton.com'

# Placeholder links: replace "" with real URLs when the models are live.
PROFILES={'printables':'','thangs':'','makerworld':''}
DESIGNS=[
 dict(slug='acoustic-panel', no='01', name='Modular Acoustic Panel', kicker='Studio · Renter friendly',
  dek='Tool-free acoustic panels that build to any size from printed frame parts, rockwool and fabric. No drilling, no track, nothing glued to the wall.',
  imgs=[('acoustic-panel-kit.jpg','The genderless frame kit: rail, interior rail, corner, tee, cross and keys'),('acoustic-panel-cross.jpg','Cross piece, 100 × 100 mm'),('acoustic-panel-tee.jpg','Tee piece, 100 × 50 mm')],
  story=['I wanted real acoustic treatment in rooms I am not allowed to drill into. The commercial stretched-fabric track systems work, but they screw into the wall and cost a lot for a renter.',
         'So the frame is printed. 100 mm rails and 50 mm corners lock together to whatever size the wall needs, a rockwool batt sits inside, and one piece of fabric is clamped twice, at the front and again at the back, so it pulls itself tight instead of relying on your hands.',
         'The latest version is genderless: every port is the same socket, and parts join with a small printed key. That means one tee, one cross, and rails that go in either way round, so there is no wrong piece to print.'],
  specs=[('Frame depth','52.4 mm'),('Rail','100 mm, plain or interior'),('Joints','Same socket everywhere, printed key'),('Core','Rockwool batt, fabric face'),('Mounting','Lean, Command strips, screws or a pegboard'),('Material','PLA'),('Printer','Tested on Bambu Lab P1S')],
  status='In testing', shop=dict(label='Get a finished panel built for your room', href=''),
 ),
 dict(slug='gift-box', no='02', name='Printable Gift Box', kicker='Gifts · Two colours',
  dek='An 80 mm gift box where the box is part of the gift. A full-cover lid with a ribbon that drops into grooves, a tray inside, and a hidden sleeve for a card or cash.',
  imgs=[('gift-box-closed.jpg','Classic, closed: the lid comes all the way down, so no seam shows'),('gift-box-open.jpg','Lift the lid and the gift sits in the tray')],
  story=['I wanted a box that looks wrapped without any paper, and that someone would keep after the gift is open.',
         'The lid is the whole wrap. It comes down to the table over an inner tray, so the split never shows from any side, and a one-colour ribbon cross drops into grooves on top. Under the lid is a sleeve that holds a card or a folded bill.',
         'There is a 50 mm mini that uses the exact same clearances, so you can check the fit on your printer in a fraction of the time before printing the full size.'],
  specs=[('Size','80 mm cube (50 mm mini fit test)'),('Parts','Lid, tray, ribbon cross'),('Card sleeve','Cards 55 to 58 mm wide, or a folded bill'),('Colours','Two: lid and ribbon, no AMS needed'),('Layer height','0.20 mm'),('Material','PLA'),('Printer','Tested on Bambu Lab P1S')],
  status='Mini fit tested', shop=None,
 ),
 dict(slug='poker-chips', no='03', name='Coin Poker Chips', kicker='Games · Two looks',
  dek='39 mm poker chips where a real US coin sets the value. Press in a penny, nickel, dime or quarter and the chip is worth exactly that.',
  imgs=[('poker-chips-edge-spot.jpg','Edge-spot look, with the coin pocket and the value printed on the floor'),('poker-chips-suit.jpg','Suit look, with card suits around the rim')],
  story=['I wanted a home game set where nobody argues about what a chip is worth. The coin in the middle answers it.',
         'Each chip has a pocket sized to one coin with small crush ribs that grip it, plus a push-out hole on the back so the coin comes out again. The value is printed on the pocket floor too, so an empty chip still reads.',
         'There are two looks, edge spots or card suits, and a sealed version that pauses the print to lock the coin inside for good. The fit was dialled in with a printed test ladder for each coin.'],
  specs=[('Diameter','39 mm'),('Thickness','3.4 mm'),('Values','1¢, 5¢, 10¢, 25¢'),('Versions','Removable coin or sealed'),('Colours','Two, best with an AMS'),('Material','PLA'),('Printer','Tested on Bambu Lab P1S')],
  status='Fit tested', shop=None,
 ),
]

FONTS='''@font-face{font-family:"Inter Tight";src:url(/conversations/fonts/inter-tight-latin-400-normal.woff2) format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:"Inter Tight";src:url(/conversations/fonts/inter-tight-latin-500-normal.woff2) format("woff2");font-weight:500;font-display:swap}
@font-face{font-family:"Inter Tight";src:url(/conversations/fonts/inter-tight-latin-700-normal.woff2) format("woff2");font-weight:700;font-display:swap}
@font-face{font-family:"Inter Tight";src:url(/conversations/fonts/inter-tight-latin-800-normal.woff2) format("woff2");font-weight:800;font-display:swap}
@font-face{font-family:"Instrument Serif";src:url(/conversations/fonts/instrument-serif-latin-400-normal.woff2) format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:"Instrument Serif";src:url(/conversations/fonts/instrument-serif-latin-400-italic.woff2) format("woff2");font-weight:400;font-style:italic;font-display:swap}'''

CSS=FONTS+'''
:root{--paper:#ECE8DF;--paper-2:#E1DCD0;--ink:#1D1B18;--accent:#B5441F;--muted:#6C665D;--rule:#BDB6A9;
--sans:"Inter Tight","Helvetica Neue",Arial,sans-serif;--serif:"Instrument Serif","Didot",Georgia,serif;color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font-family:var(--sans);font-size:17px;line-height:1.5;
  padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
a{color:inherit}
a:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
img{max-width:100%;display:block}
.wrap{max-width:1180px;margin:0 auto}
.preview{margin:12px auto 0;max-width:1180px;border:1px dashed var(--accent);color:var(--accent);font-size:13px;padding:8px 12px;border-radius:6px;background:#F6EDE6}
nav.top{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:16px;padding-block:22px 18px;border-bottom:1px solid var(--rule);font-size:13px}
.mark{display:flex;align-items:center;gap:8px;font-weight:800;letter-spacing:-.02em;font-size:16px;text-decoration:none;text-transform:uppercase}
.mark i{display:block;width:22px;height:11px;background:var(--ink)}
nav.top ul{display:flex;gap:22px;list-style:none;margin:0;padding:0}
nav.top ul a{text-decoration:none}
nav.top ul a[aria-current]{border-bottom:1px solid currentColor}
.ig{justify-self:end;font-size:13px;text-decoration:none}
.mast{padding-block:64px 0;text-align:center}
.mast h1{margin:0;font-weight:800;font-size:min(13vw,150px);letter-spacing:-.075em;line-height:.8;text-transform:uppercase}
.blurb{max-width:32rem;margin:30px auto 0;text-transform:uppercase;font-size:11px;line-height:1.5;font-weight:500}
.where{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:22px}
.bar{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:14px;margin-top:56px;padding-block:14px;border-top:1px solid var(--ink);border-bottom:1px solid var(--rule)}
.bar h2{margin:0;font-size:13px;font-weight:700}
.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));border-left:1px solid var(--rule)}
.card{border-right:1px solid var(--rule);border-bottom:1px solid var(--rule);padding:18px 18px 22px;display:flex;flex-direction:column;gap:12px;text-decoration:none}
.card .ph{aspect-ratio:4/3;overflow:hidden;background:var(--paper-2)}
.card .ph img{width:100%;height:100%;object-fit:cover;transition:transform .4s ease}
.card:hover .ph img{transform:scale(1.03)}
.card .top{display:flex;justify-content:space-between;align-items:center;font-size:12px;color:var(--muted)}
.card h3{margin:0;font-family:var(--serif);font-weight:400;font-size:clamp(30px,2.8vw,38px);line-height:1;letter-spacing:-.015em}
.card:hover h3{color:var(--accent)}
.card p{margin:0;font-size:15px;line-height:1.4}
.pill{display:inline-block;border:1px solid var(--ink);border-radius:99px;padding:2px 10px;font-size:12px;text-decoration:none;white-space:nowrap}
.pill.st{border-color:var(--accent);color:var(--accent)}
.how{display:grid;grid-template-columns:150px minmax(0,1fr);gap:24px;padding-block:48px;border-bottom:1px solid var(--rule)}
.how h2{margin:0;font-size:13px;font-weight:700}
.how ol{margin:0;padding:0;list-style:none;border-top:1px solid var(--ink);counter-reset:s}
.how li{display:grid;grid-template-columns:3rem minmax(0,1fr);gap:12px;padding:16px 0;border-bottom:1px solid var(--rule);counter-increment:s}
.how li::before{content:counter(s,decimal-leading-zero);font-family:var(--serif);font-size:28px;line-height:1;color:var(--accent)}
footer{padding-block:28px 48px;border-top:1px solid var(--ink);margin-top:48px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px;font-size:13px;color:var(--muted)}
/* design page */
.crumb{font-size:13px;color:var(--muted);padding-top:22px}
.crumb a{text-decoration:none}
.hero{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:40px;padding-block:28px 40px;border-bottom:1px solid var(--ink)}
.gal .main{aspect-ratio:4/3;background:var(--paper-2);overflow:hidden}
.gal .main img{width:100%;height:100%;object-fit:cover}
.gal figcaption{font-size:12px;color:var(--muted);margin-top:8px;min-height:1.5em}
.thumbs{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}
.thumbs button{padding:0;border:1px solid var(--rule);background:none;cursor:pointer;width:84px;aspect-ratio:4/3;overflow:hidden}
.thumbs button[aria-pressed="true"]{border:2px solid var(--ink)}
.thumbs img{width:100%;height:100%;object-fit:cover}
.info .k{font-size:13px;font-weight:700;color:var(--accent);margin:0 0 12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.info h1{margin:0;font-family:var(--serif);font-weight:400;font-size:clamp(48px,6vw,84px);line-height:.92;letter-spacing:-.02em}
.info .dek{font-size:clamp(18px,1.7vw,21px);line-height:1.38;letter-spacing:-.015em;font-weight:500;margin:20px 0 0}
.dl{margin-top:28px}
.dl h2{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;margin:0 0 10px}
.btns{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.btn{display:flex;flex-direction:column;justify-content:center;gap:2px;min-height:58px;padding:10px 14px;border:1px solid var(--ink);border-radius:10px;text-decoration:none;font-weight:700;font-size:15px;background:var(--ink);color:var(--paper)}
.btn small{font-weight:500;font-size:11px;opacity:.75}
.btn.off{background:transparent;color:var(--muted);border-style:dashed;border-color:var(--rule);cursor:default}
.free{font-size:12px;color:var(--muted);margin:10px 0 0}
.shop{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:18px;padding:14px 16px;border:1px solid var(--rule);border-radius:10px;text-decoration:none;font-size:15px}
.shop b{font-family:var(--serif);font-weight:400;font-size:22px}
.shop.off{border-style:dashed;color:var(--muted)}
.body{display:grid;grid-template-columns:150px minmax(0,1fr) minmax(0,.8fr);gap:32px;padding-block:44px;border-bottom:1px solid var(--rule)}
.body h2{margin:0;font-size:13px;font-weight:700}
.story p{margin:0 0 16px;font-size:18px;line-height:1.55;max-width:36rem}
.story p:first-child::first-letter{font-family:var(--serif);font-size:3.3em;float:left;line-height:.8;margin:6px 8px 0 0;color:var(--accent)}
dl.specs{margin:0;border-top:1px solid var(--ink)}
dl.specs div{display:grid;grid-template-columns:7.5rem minmax(0,1fr);gap:10px;padding:10px 0;border-bottom:1px solid var(--rule);font-size:14px}
dl.specs dt{color:var(--muted)}
dl.specs dd{margin:0}
.more{padding-block:40px}
.more .row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));border-left:1px solid var(--rule);border-top:1px solid var(--rule)}
.cross{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-top:28px;padding:22px;border:1px solid var(--ink)}
.cross p{margin:0;font-family:var(--serif);font-size:clamp(24px,2.6vw,32px);line-height:1.05}
@media (max-width:900px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}.body{grid-template-columns:1fr}}
@media (max-width:720px){
  nav.top{grid-template-columns:1fr auto}
  nav.top ul{grid-column:1/-1;grid-row:2}
  .grid,.more .row{grid-template-columns:1fr}
  .hero{grid-template-columns:1fr;gap:24px}
  .how{grid-template-columns:1fr;gap:12px}
  .btns{grid-template-columns:1fr}
  .cross{flex-direction:column;align-items:flex-start}
}
'''

HEAD='''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<script async src="https://www.googletagmanager.com/gtag/js?id=G-Y7P9FGW6PT"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){{dataLayer.push(arguments)}}gtag("js",new Date());gtag("config","G-Y7P9FGW6PT");</script><script defer src="/_vercel/insights/script.js"></script>
<title>{title}</title>
<meta name="description" content="{desc}">
<link rel="canonical" href="{url}">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{desc}">
<meta property="og:image" content="{img}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
{ld}
<link rel="stylesheet" href="/3d/3d.css">
</head><body>
<!-- PREVIEW: remove this banner when the section goes live -->
<p class="preview"><b>Preview, not linked from the site yet.</b> Pictures are renders of the 3D files until photos of the prints go in. Download buttons are placeholders until each model is posted.</p>
<div class="wrap">
<nav class="top" aria-label="Site">
  <a class="mark" href="/"><i aria-hidden="true"></i>Stuart Singleton</a>
  <ul>
    <li><a href="/photos">Photography</a></li>
    <li><a href="/shop">Shop</a></li>
    <li><a href="/3d"{cur}>3D Designs</a></li>
  </ul>
  <a class="ig" href="https://instagram.com/stuartsingleton" target="_blank" rel="noopener">@stuartsingleton</a>
</nav>
'''
FOOT='''<footer><span>3D Designs by Stuart Singleton</span><span>Designed and test-printed in Nashville, Tennessee</span></footer>
</div>
</body></html>
'''
e=html.escape
def ld(obj): return '<script type="application/ld+json">'+json.dumps(obj,ensure_ascii=False)+'</script>'

PLATS=[('printables','Printables'),('thangs','Thangs'),('makerworld','MakerWorld')]

def btns(d):
    out=[]
    for k,label in PLATS:
        href=d.get('links',{}).get(k,'')
        if href: out.append(f'<a class="btn" href="{e(href)}" target="_blank" rel="noopener" data-plat="{k}">{label}<small>Free download</small></a>')
        else: out.append(f'<span class="btn off" data-plat="{k}" title="Link not added yet">{label}<small>Coming soon</small></span>')
    return '\n      '.join(out)

def card(d):
    img,alt=d['imgs'][0]
    return f'''    <a class="card" href="/3d/{d['slug']}">
      <div class="ph"><img src="/3d/img/{img}" alt="{e(alt)}" loading="lazy" width="1200" height="900"></div>
      <div class="top"><span class="pill st">{e(d['status'])}</span><span>No. {d['no']}</span></div>
      <h3>{e(d['name'])}</h3>
      <p>{e(d['dek'])}</p>
    </a>'''

open(ROOT+'/3d.css','w').write(CSS.strip()+'\n')

# index
idx=HEAD.format(title='3D Designs by Stuart Singleton',desc='Printable designs by Stuart Singleton: the story behind each one, photos of the real print, and free downloads on Printables, Thangs and MakerWorld.',
  url=SITE+'/3d',img=SITE+'/3d/img/acoustic-panel-kit.jpg',cur=' aria-current="page"',
  ld=ld({"@context":"https://schema.org","@type":"CollectionPage","name":"3D Designs","url":SITE+"/3d","author":{"@type":"Person","@id":SITE+"/#stuart","name":"Stuart Singleton"}}))
prof=''.join(f'<a class="pill" href="{e(PROFILES[k])}" target="_blank" rel="noopener">{l}</a>' if PROFILES[k] else f'<span class="pill" style="border-style:dashed;color:var(--muted)" title="Profile link not added yet">{l}</span>' for k,l in PLATS)
idx+=f'''
<header class="mast">
  <h1>3D Designs</h1>
  <p class="blurb">Things I designed because I needed them, then printed, broke and fixed until they worked. Each one has the story, photos of the real print, and free files on the site you already use.</p>
  <div class="where">{prof}</div>
</header>

<section aria-label="Designs">
  <div class="bar"><h2>Designs</h2><span class="pill">3 designs</span></div>
  <div class="grid">
{chr(10).join(card(d) for d in DESIGNS)}
  </div>
</section>

<section class="how" aria-label="How it works">
  <h2>How it works</h2>
  <ol>
    <li><span><b>Read the story here.</b> Why I made it, what I tested, and photos of the print on my own desk.</span></li>
    <li><span><b>Download where you already have an account.</b> The same files are on Printables, Thangs and MakerWorld, with print profiles.</span></li>
    <li><span><b>Or skip the printer.</b> Some designs come as a finished, printed piece. Look for "Shop the printed version".</span></li>
  </ol>
</section>

<div class="cross"><p>Also by me: fine art photo prints, shipped from the print lab.</p><a class="pill" href="/shop">Visit the shop</a></div>
'''+FOOT
open(ROOT+'/index.html','w').write(idx)

for d in DESIGNS:
    os.makedirs(f"{ROOT}/{d['slug']}",exist_ok=True)
    url=f"{SITE}/3d/{d['slug']}"
    main,malt=d['imgs'][0]
    thumbs=''.join(f'<button type="button" aria-pressed="{str(i==0).lower()}" data-src="/3d/img/{im}" data-cap="{e(a)}" aria-label="Show: {e(a)}"><img src="/3d/img/{im}" alt="" loading="lazy"></button>' for i,(im,a) in enumerate(d['imgs']))
    if d['shop']:
        s=d['shop']
        shop=(f'<a class="shop" href="{e(s["href"])}"><span><b>Shop the printed version</b><br>{e(s["label"])}</span><span aria-hidden="true">→</span></a>' if s['href']
              else f'<span class="shop off" title="Shop link not added yet"><span><b>Shop the printed version</b><br>{e(s["label"])}</span><span>Coming soon</span></span>')
    else: shop=''
    others=[o for o in DESIGNS if o is not d]
    p=HEAD.format(title=f"{d['name']}, a 3D printable design by Stuart Singleton",desc=d['dek'],url=url,img=f"{SITE}/3d/img/{main}",cur='',
      ld=ld({"@context":"https://schema.org","@type":"CreativeWork","name":d['name'],"description":d['dek'],"url":url,"image":f"{SITE}/3d/img/{main}","creator":{"@type":"Person","@id":SITE+"/#stuart","name":"Stuart Singleton"}}))
    p+=f'''<p class="crumb"><a href="/3d">3D Designs</a> / No. {d['no']}</p>
<section class="hero">
  <figure class="gal" style="margin:0">
    <div class="main"><img id="main" src="/3d/img/{main}" alt="{e(malt)}" width="1200" height="900"></div>
    <figcaption id="cap">{e(malt)}</figcaption>
    <div class="thumbs">{thumbs}</div>
  </figure>
  <div class="info">
    <p class="k"><span>{e(d['kicker'])}</span><span class="pill st">{e(d['status'])}</span></p>
    <h1>{e(d['name'])}</h1>
    <p class="dek">{e(d['dek'])}</p>
    <div class="dl">
      <h2>Download the files</h2>
      <div class="btns">
      {btns(d)}
      </div>
      <p class="free">Same files and print profile on all three. Pick the one you already use.</p>
    </div>
    {shop}
  </div>
</section>

<section class="body">
  <h2>Why I made it</h2>
  <div class="story">{''.join(f'<p>{e(x)}</p>' for x in d['story'])}</div>
  <dl class="specs">{''.join(f'<div><dt>{e(k)}</dt><dd>{e(v)}</dd></div>' for k,v in d['specs'])}</dl>
</section>

<section class="more" aria-label="More designs">
  <div class="bar" style="margin-top:0"><h2>More designs</h2><a class="pill" href="/3d">See all</a></div>
  <div class="row">
{chr(10).join(card(o) for o in others)}
  </div>
  <div class="cross"><p>Like how I see things? My photography is for sale as fine art prints.</p><a class="pill" href="/shop">Visit the shop</a></div>
</section>
<script>
document.querySelectorAll('.thumbs button').forEach(function(b){{b.addEventListener('click',function(){{
  var m=document.getElementById('main');m.src=b.dataset.src;m.alt=b.dataset.cap;document.getElementById('cap').textContent=b.dataset.cap;
  document.querySelectorAll('.thumbs button').forEach(function(x){{x.setAttribute('aria-pressed',String(x===b))}});
}})}});
</script>
'''+FOOT
    open(f"{ROOT}/{d['slug']}/index.html",'w').write(p)
print('done')
