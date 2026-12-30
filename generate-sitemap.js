#!/usr/bin/env node
/**
 * generate-sitemap.js
 * ────────────────────────────────────────────────────────────────────────────
 * Builds sitemap.xml (+ robots.txt) for stuartsingleton.com so Google can
 * discover every indexable page — the homepage, the shop, and all per-photo
 * /print/<slug> pages.
 *
 * Reads print/index.json (the slug<->id map written by generate-print-pages.js)
 * — it does NOT hit Supabase or regenerate any print pages, so it's safe to run
 * any time. Run AFTER generate-print-pages.js so the print list is current:
 *
 *   node generate-print-pages.js && node generate-sitemap.js
 *
 * Output:  ./sitemap.xml   ./robots.txt   (repo root, served at site root)
 *
 * Excluded on purpose: /p (SPA buy route, dupes the print pages), /mr.manager
 * (admin), /print-success, /whoami (utility routes). Only canonical, public,
 * indexable URLs belong in a sitemap.
 */

const fs = require('fs');
const path = require('path');

const SITE = 'https://stuartsingleton.com';
const today = new Date().toISOString().slice(0, 10);

// Top-level public routes worth indexing (priority is a hint, not a ranking).
const topRoutes = [
  { loc: `${SITE}/`,       priority: '1.0', changefreq: 'weekly'  },
  { loc: `${SITE}/shop`,   priority: '0.9', changefreq: 'weekly'  },
  { loc: `${SITE}/photos`, priority: '0.8', changefreq: 'weekly'  },
  { loc: `${SITE}/book`,   priority: '0.9', changefreq: 'monthly' },
  { loc: `${SITE}/music`, priority: '0.8', changefreq: 'monthly' },
  { loc: `${SITE}/music/beats`, priority: '0.7', changefreq: 'monthly' },
  { loc: `${SITE}/prints`, priority: '0.9', changefreq: 'weekly'  },
  { loc: `${SITE}/gear`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/deals`, priority: '0.5', changefreq: 'monthly' },
  { loc: `${SITE}/agents`, priority: '0.5', changefreq: 'monthly' },
  // Conversations: open posts only. Add a post here when it opens (locked ones are noindex).
  { loc: `${SITE}/conversations`, priority: '0.8', changefreq: 'weekly' },
  ...['1000-true-fans', 'where-your-spotify-money-goes', 'cover-songs', 'independent-artist',
    'analog-vs-digital-recording', 'why-film-looks-different', 'film-vs-digital', 'sunbalance', 'glossary']
    .map((slug) => ({ loc: `${SITE}/conversations/${slug}`, priority: '0.7', changefreq: 'monthly' })),
  { loc: `${SITE}/guides`, priority: '0.7', changefreq: 'weekly' },
  { loc: `${SITE}/guides/build-your-photo-site`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/guides/sell-prints-without-inventory`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/guides/backup-your-photos`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/guides/access-your-files-anywhere`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/guides/second-brain-for-ai`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/guides/connect-claude-to-instagram`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/guides/print-on-demand-merch-store`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/guides/where-to-register-a-song`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/guides/masters-vs-publishing`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/guides/build-your-music-team`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/guides/home-emergency-kit`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/sunbalance`, priority: '0.5', changefreq: 'monthly' },
  { loc: `${SITE}/lut-converter`, priority: '0.5', changefreq: 'monthly' },
  { loc: `${SITE}/3d`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/3d/bokeh-kit`, priority: '0.6', changefreq: 'monthly' },
  { loc: `${SITE}/3d/lens-hoods`, priority: '0.5', changefreq: 'monthly' },
  { loc: `${SITE}/3d/watch-case`, priority: '0.5', changefreq: 'monthly' },
  { loc: `${SITE}/3d/gift-box`, priority: '0.5', changefreq: 'monthly' },
  { loc: `${SITE}/3d/ring-dish`, priority: '0.5', changefreq: 'monthly' },
  { loc: `${SITE}/3d/ruler`, priority: '0.5', changefreq: 'monthly' },
];

// Per-photo print pages from the slug map.
const mapPath = path.join(__dirname, 'print', 'index.json');
let printSlugs = [];
try {
  printSlugs = Object.keys(JSON.parse(fs.readFileSync(mapPath, 'utf8')));
} catch (e) {
  console.warn('Could not read print/index.json — sitemap will omit print pages.', e.message);
}
const printRoutes = printSlugs.map(slug => ({
  loc: `${SITE}/print/${slug}`, priority: '0.8', changefreq: 'monthly',
}));

// Live smart collections (collections/index.json, written by generate-collection-pages.js).
let collectionRoutes = [];
try {
  const cmap = JSON.parse(fs.readFileSync(path.join(__dirname, 'collections', 'index.json'), 'utf8'));
  const slugs = Object.keys(cmap);
  if (slugs.length) collectionRoutes = [{ loc: `${SITE}/collections`, priority: '0.8', changefreq: 'weekly' },
    ...slugs.map(slug => ({ loc: `${SITE}/collections/${slug}`, priority: '0.8', changefreq: 'weekly' }))];
} catch (e) { /* no collections yet */ }

const all = [...topRoutes, ...collectionRoutes, ...printRoutes];

const urlXml = all.map(r =>
  `  <url>\n    <loc>${r.loc}</loc>\n    <lastmod>${today}</lastmod>\n` +
  `    <changefreq>${r.changefreq}</changefreq>\n    <priority>${r.priority}</priority>\n  </url>`
).join('\n');

const sitemap =
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urlXml}\n</urlset>\n`;

fs.writeFileSync(path.join(__dirname, 'sitemap.xml'), sitemap);

// NOTE (2026-07-17): never emit `Disallow: /p` — robots rules are PREFIX
// matches, so it blocked /print/*, /photos, and /p (all 132 product pages
// uncrawlable). This template previously clobbered the cf37e75 robots fix on
// every regen. Keep the explicit Allows in sync with the cf37e75 intent.
//
// NOTE (2026-07-29): `Disallow: /S137devhub` was added to robots.txt by hand in
// 772a72f and this template silently dropped it again on the next regen — the
// EXACT failure mode the 2026-07-17 note above describes. Anything hand-edited
// into robots.txt has to be added HERE or it lives until the next `node
// generate-sitemap.js`. Every Disallow below must stay prefix-safe.
const robots =
  `User-agent: *\n` +
  `Allow: /\n` +
  `Allow: /shop\n` +
  `Allow: /photos\n` +
  `Allow: /book\n` +
  `Allow: /p\n` +
  `Allow: /print/\n` +
  `Allow: /catalog.json\n` +
  `Allow: /llms.txt\n` +
  `Allow: /agents\n` +
  `Disallow: /mr.manager\n` +
  `Disallow: /g/\n` +            // private client galleries (also noindex via vercel.json headers)
  `Disallow: /S137devhub\n` +
  `Disallow: /api/\n\n` +
  `Sitemap: ${SITE}/sitemap.xml\n`;

fs.writeFileSync(path.join(__dirname, 'robots.txt'), robots);

console.log(`Wrote sitemap.xml with ${all.length} URLs (${printRoutes.length} print pages) and robots.txt`);
