#!/usr/bin/env node
/**
 * generate-collection-pages.js
 * ----------------------------------------------------------------------------
 * One static, crawlable page per LIVE smart collection at /collections/<slug>,
 * plus a hub at /collections. Collections come from the public.collections table
 * (anon can read status = 'live' only, so drafts never reach this script).
 *
 * A collection is a list of photo ids picked from Claude's smart tags (see
 * refresh_collection() in Supabase). The same photo can sit in many collections;
 * every tile links to that photo's one canonical /print/<slug> page, so nothing is
 * duplicated and each collection page is a search landing page ("reflection
 * photography prints", "nashville wall art") that feeds the product pages.
 *
 * Only photos that are for sale and visible (what fetchCatalog returns) are shown.
 * A live collection with fewer than MIN_PHOTOS sellable photos is skipped.
 * Copy contains NO em dashes (house rule).
 *
 * Run from repo root:   node generate-collection-pages.js
 * Output:               ./collections/<slug>.html, ./collections/index.json, ./collections.html
 */

const fs = require('fs');
const path = require('path');
const { fetchCatalog, renderURL, SITE } = require('./catalog-data.js');
const { beacon, esc, clampDesc } = require('./generate-print-pages.js');

const SUPA_URL = 'https://zbcdeglxwrappriwpxwt.supabase.co';
// Public anon key (same one the site and catalog-data.js ship).
const SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpiY2RlZ2x4d3JhcHByaXdweHd0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM5MzcyODUsImV4cCI6MjA4OTUxMzI4NX0.IMGxd2IIRvVWgA441aLFtH2VujrZgVRehv2Hb2qNEus';
const OUT_DIR = path.join(__dirname, 'collections');
const MIN_PHOTOS = 4;

async function fetchLiveCollections() {
  const r = await fetch(`${SUPA_URL}/rest/v1/collections?select=slug,name,h1,seo_title,meta_description,intro,photo_ids,cover_photo_id,sort&status=eq.live&order=sort.asc`,
    { headers: { apikey: SUPA_KEY, authorization: `Bearer ${SUPA_KEY}` } });
  if (!r.ok) throw new Error(`collections fetch ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

function head({ title, desc, canonical, ogImage, ld }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script async src="https://www.googletagmanager.com/gtag/js?id=G-Y7P9FGW6PT"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-Y7P9FGW6PT');
</script>
${beacon(null)}
<script src="/meta-pixel.js" async></script>
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${canonical}">
<link rel="icon" href="/favicon.ico" sizes="any">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(ogImage)}">
<meta property="og:url" content="${canonical}">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${JSON.stringify(ld)}</script>
<style>
  body { margin:0; background:#fff; color:#1a1a1a; line-height:1.55;
    font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif; }
  .wrap { max-width:1100px; margin:0 auto; padding:30px 24px 60px; }
  nav.crumbs { font-size:.8rem; color:#999; margin-bottom:14px; }
  nav.crumbs a { color:#777; }
  h1 { font-size:1.7rem; margin:0 0 8px; }
  .intro { color:#555; font-size:.98rem; max-width:680px; margin:0 0 6px; }
  .meta { color:#999; font-size:.82rem; margin:0 0 22px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(220px,1fr)); gap:22px; }
  .tile { text-decoration:none; color:#1a1a1a; display:block; }
  .tile img { width:100%; height:auto; aspect-ratio:4/5; object-fit:cover; display:block; background:#f2f2f2; }
  .tile span { display:block; font-size:.86rem; margin-top:8px; }
  .tile small { display:block; color:#999; font-size:.78rem; }
  h2 { font-size:1.05rem; margin:40px 0 8px; }
  ul.more { padding-left:18px; font-size:.9rem; columns:2; }
  ul.more li { margin:3px 0; }
  ul.more a { color:#1a1a1a; }
  .hub { display:grid; grid-template-columns:repeat(auto-fill,minmax(250px,1fr)); gap:26px; }
  .hub a { text-decoration:none; color:#1a1a1a; }
  .hub img { width:100%; height:auto; aspect-ratio:3/2; object-fit:cover; display:block; background:#f2f2f2; }
  .hub b { display:block; margin-top:8px; font-weight:600; }
  .hub small { color:#999; }
  footer { margin-top:44px; padding-top:16px; border-top:1px solid #eee; font-size:.82rem; color:#999; }
  footer a { color:#777; }
  @media (max-width:520px) { .grid { grid-template-columns:repeat(2,1fr); gap:12px; } ul.more { columns:1; } }
</style>
</head>`;
}

const FOOTER = `    <footer>
      Photographs by <a href="/">Stuart Singleton</a>, Nashville TN ·
      <a href="/collections">All collections</a> · <a href="/prints">All prints</a> · <a href="/shop">Shop</a> · <a href="/returns">Shipping &amp; returns</a> · <a href="/contact">Contact</a>
    </footer>`;

function tileHTML(it) {
  const from = it.priceRangeUSD ? `from $${Math.round(it.priceRangeUSD.min)}` : 'print options';
  return `      <a class="tile" href="/print/${esc(it.slug)}"><img loading="lazy" src="${esc(renderURL(it.src, 600, 78))}" alt="${esc(it.description || it.title)}" width="600" height="750"><span>${esc(it.title)}</span><small>${from}</small></a>`;
}

function collectionHTML(c, items, others) {
  const canonical = `${SITE}/collections/${c.slug}`;
  const h1 = c.h1 || `${c.name} Photography Prints`;
  const title = c.seo_title || `${h1} | Stuart Singleton`;
  const lows = items.map(i => i.priceRangeUSD && i.priceRangeUSD.min).filter(Boolean);
  const from = lows.length ? Math.round(Math.min(...lows)) : null;
  const desc = clampDesc(c.meta_description || `${items.length} ${h1.toLowerCase()} by Stuart Singleton. Archival paper, printed on demand.`);
  const cover = items.find(i => i.id === c.cover_photo_id) || items[0];
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'CollectionPage', '@id': canonical, url: canonical, name: h1, description: desc,
        isPartOf: { '@type': 'WebSite', name: 'Stuart Singleton', url: SITE },
        author: { '@type': 'Person', name: 'Stuart Singleton', url: SITE },
        primaryImageOfPage: cover ? cover.ogImage : undefined,
        mainEntity: { '@type': 'ItemList', numberOfItems: items.length,
          itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, url: it.printPage, name: it.title })) } },
      { '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: SITE + '/' },
        { '@type': 'ListItem', position: 2, name: 'Collections', item: SITE + '/collections' },
        { '@type': 'ListItem', position: 3, name: c.name, item: canonical } ] },
    ],
  };
  const moreLinks = others.filter(o => o.slug !== c.slug)
    .map(o => `      <li><a href="/collections/${esc(o.slug)}">${esc(o.h1 || o.name)}</a></li>`).join('\n');
  return `${head({ title, desc, canonical, ogImage: cover ? cover.ogImage : `${SITE}/og-shop.jpg`, ld })}
<body>
  <main class="wrap">
    <nav class="crumbs"><a href="/">Home</a> / <a href="/collections">Collections</a> / ${esc(c.name)}</nav>
    <h1>${esc(h1)}</h1>
    ${c.intro ? `<p class="intro">${esc(c.intro)}</p>` : ''}
    <p class="meta">${items.length} prints${from ? ` · from $${from}` : ''} · archival paper, printed on demand, free shipping to 35 countries</p>
    <div class="grid">
${items.map(tileHTML).join('\n')}
    </div>
${moreLinks ? `    <h2>More collections</h2>\n    <ul class="more">\n${moreLinks}\n    </ul>` : ''}
${FOOTER}
  </main>
</body>
</html>`;
}

function hubHTML(list) {
  const canonical = `${SITE}/collections`;
  const title = 'Photography Print Collections | Stuart Singleton';
  const desc = `Browse fine art photography prints by theme: ${list.slice(0, 5).map(x => x.c.name.toLowerCase()).join(', ')} and more. Archival paper, free shipping.`;
  const ld = { '@context': 'https://schema.org', '@type': 'CollectionPage', '@id': canonical, url: canonical, name: 'Photography Print Collections', description: desc,
    hasPart: list.map(x => ({ '@type': 'CollectionPage', url: `${SITE}/collections/${x.c.slug}`, name: x.c.h1 || x.c.name })) };
  const cards = list.map(x => {
    const cover = x.items.find(i => i.id === x.c.cover_photo_id) || x.items[0];
    return `      <a href="/collections/${esc(x.c.slug)}"><img loading="lazy" src="${esc(renderURL(cover.src, 700, 78))}" alt="${esc(x.c.h1 || x.c.name)}" width="700" height="467"><b>${esc(x.c.h1 || x.c.name)}</b><small>${x.items.length} prints</small></a>`;
  }).join('\n');
  return `${head({ title, desc, canonical, ogImage: `${SITE}/og-shop.jpg`, ld })}
<body>
  <main class="wrap">
    <nav class="crumbs"><a href="/">Home</a> / Collections</nav>
    <h1>Photography Print Collections</h1>
    <p class="intro">${esc(desc)}</p>
    <div class="hub">
${cards}
    </div>
${FOOTER}
  </main>
</body>
</html>`;
}

async function main() {
  const [{ items }, live] = await Promise.all([fetchCatalog(), fetchLiveCollections()]);
  const byId = new Map(items.map(i => [Number(i.id), i]));
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const built = [];
  for (const c of live) {
    const members = (c.photo_ids || []).map(Number).map(id => byId.get(id)).filter(Boolean);
    if (members.length < MIN_PHOTOS) { console.warn(`  ! ${c.slug}: only ${members.length} sellable photos, skipped`); continue; }
    built.push({ c, items: members });
  }
  const wanted = new Set();
  const map = {};
  for (const x of built) {
    fs.writeFileSync(path.join(OUT_DIR, `${x.c.slug}.html`), collectionHTML(x.c, x.items, built.map(b => b.c)));
    wanted.add(`${x.c.slug}.html`);
    map[x.c.slug] = x.items.map(i => i.id);
  }
  fs.writeFileSync(path.join(OUT_DIR, 'index.json'), JSON.stringify(map, null, 2));
  const hubPath = path.join(__dirname, 'collections.html');
  if (built.length) fs.writeFileSync(hubPath, hubHTML(built));
  else if (fs.existsSync(hubPath)) fs.unlinkSync(hubPath);

  let pruned = 0;
  for (const f of fs.readdirSync(OUT_DIR)) {
    if (f.endsWith('.html') && !wanted.has(f)) { try { fs.unlinkSync(path.join(OUT_DIR, f)); pruned++; } catch (e) { console.warn('  ! could not prune', f); } }
  }
  console.log(`Wrote ${built.length} collection pages${pruned ? ` (pruned ${pruned})` : ''}.`);
}

module.exports = { collectionHTML, hubHTML };
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
