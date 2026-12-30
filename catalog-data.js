#!/usr/bin/env node
/**
 * catalog-data.js
 * ----------------------------------------------------------------------------
 * Single source of truth for agent-discoverability builds. Fetches the same
 * for-sale photos the shop renders, resolves each photo's largest available
 * version (print-master if registered, otherwise the largest preview/bordered
 * asset), and computes the EXACT sizes + prices the live buy modal would offer
 * using the same PRINT_SIZES table, MIN_PRINT_DPI floor, and sizesForPhoto()
 * gate that index.html uses.
 *
 * Pricing logic is MIRRORED here, never changed. If index.html changes its
 * PRINT_SIZES or DPI floor, update the constants below to match.
 *
 * Consumed by:
 *   - generate-print-pages.js   -> static /print/<slug>.html (JSON-LD + OG + price)
 *   - generate-catalog.js       -> /catalog.json feed
 *
 * Gate by PIXELS not inches (v22 lesson): a size is offered only if the photo's
 * long edge has >= longIn * MIN_PRINT_DPI pixels. Never exposes a size the
 * server-side checkout gate would reject.
 *
 * No npm install needed (Node 18+ global fetch).
 */

const SUPA_URL = 'https://zbcdeglxwrappriwpxwt.supabase.co';
const SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpiY2RlZ2x4d3JhcHByaXdweHd0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM5MzcyODUsImV4cCI6MjA4OTUxMzI4NX0.IMGxd2IIRvVWgA441aLFtH2VujrZgVRehv2Hb2qNEus';
const SITE = 'https://stuartsingleton.com';

// ---- MIRRORED FROM index.html (do not diverge) -----------------------------
// Prices are SET prices without shipping (Option D, 2026-12-19): print_products.set_price_cents.
// Shipping is added at checkout for the buyer's country.
const PRINT_SIZES = [
  { sku: 'GLOBAL-FAP-4X6',         label: '4x6"',         price: 1700,  framed: false, shortIn: 4,  longIn: 6,  ratio: 1.5 },
  { sku: 'GLOBAL-FAP-6X9',         label: '6x9"',         price: 2100,  framed: false, shortIn: 6,  longIn: 9,  ratio: 1.5 },
  { sku: 'GLOBAL-FAP-8X12',        label: '8x12"',        price: 3100,  framed: false, shortIn: 8,  longIn: 12, ratio: 1.5 },
  { sku: 'GLOBAL-FAP-12X18',       label: '12x18"',       price: 4400,  framed: false, shortIn: 12, longIn: 18, ratio: 1.5 },
  { sku: 'GLOBAL-FAP-16X24',       label: '16x24"',       price: 6400,  framed: false, shortIn: 16, longIn: 24, ratio: 1.5 },
  { sku: 'GLOBAL-FAP-24X36',       label: '24x36"',       price: 9700, framed: false, shortIn: 24, longIn: 36, ratio: 1.5 },
  { sku: 'GLOBAL-CFPM-MOTH-8X12',  label: '8x12" Framed', price: 11000, framed: true,  shortIn: 8,  longIn: 12, ratio: 1.5 },
  { sku: 'GLOBAL-CFPM-MOTH-16X24', label: '16x24" Framed',price: 27500, framed: true,  shortIn: 16, longIn: 24, ratio: 1.5 },
  { sku: 'GLOBAL-FAP-6X8',         label: '6x8"',         price: 2000,  framed: false, shortIn: 6,  longIn: 8,  ratio: 4/3 },
  { sku: 'GLOBAL-FAP-9X12',        label: '9x12"',        price: 3300,  framed: false, shortIn: 9,  longIn: 12, ratio: 4/3 },
  { sku: 'GLOBAL-FAP-12X16',       label: '12x16"',       price: 4400,  framed: false, shortIn: 12, longIn: 16, ratio: 4/3 },
  // Canvas (2026-11-02): 150 DPI floor, same as print_products.min_dpi and the checkout gate.
  { sku: 'GLOBAL-CAN-8X12',      label: '8x12" Canvas',        price: 6000,  framed: false, material: 'canvas', shortIn: 8,  longIn: 12, ratio: 1.5, minDpi: 150 },
  { sku: 'GLOBAL-CAN-12X18',     label: '12x18" Canvas',       price: 8800, framed: false, material: 'canvas', shortIn: 12, longIn: 18, ratio: 1.5, minDpi: 150 },
  { sku: 'GLOBAL-CAN-16X24',     label: '16x24" Canvas',       price: 11800, framed: false, material: 'canvas', shortIn: 16, longIn: 24, ratio: 1.5, minDpi: 150 },
  { sku: 'GLOBAL-CAN-20X30',     label: '20x30" Canvas',       price: 14100, framed: false, material: 'canvas', shortIn: 20, longIn: 30, ratio: 1.5, minDpi: 150 },
  { sku: 'GLOBAL-CAN-24X36',     label: '24x36" Canvas',       price: 17900, framed: false, material: 'canvas', shortIn: 24, longIn: 36, ratio: 1.5, minDpi: 150 },
  { sku: 'GLOBAL-FRA-CAN-8X12',  label: '8x12" Float Canvas',  price: 11000, framed: false, material: 'float',  shortIn: 8,  longIn: 12, ratio: 1.5, minDpi: 150 },
  { sku: 'GLOBAL-FRA-CAN-12X18', label: '12x18" Float Canvas', price: 14800, framed: false, material: 'float',  shortIn: 12, longIn: 18, ratio: 1.5, minDpi: 150 },
  { sku: 'GLOBAL-FRA-CAN-16X24', label: '16x24" Float Canvas', price: 18800, framed: false, material: 'float',  shortIn: 16, longIn: 24, ratio: 1.5, minDpi: 150 },
  { sku: 'GLOBAL-FRA-CAN-24X36', label: '24x36" Float Canvas', price: 27900, framed: false, material: 'float',  shortIn: 24, longIn: 36, ratio: 1.5, minDpi: 150 },
  // Posters (2026-11-03): 170gsm silk, 150 DPI.
  { sku: 'GLOBAL-BLP-8X12',      label: '8x12" Poster',        price: 2100,  framed: false, material: 'poster', shortIn: 8,  longIn: 12, ratio: 1.5, minDpi: 150 },
  { sku: 'GLOBAL-BLP-12X18',     label: '12x18" Poster',       price: 2400,  framed: false, material: 'poster', shortIn: 12, longIn: 18, ratio: 1.5, minDpi: 150 },
  { sku: 'GLOBAL-BLP-16X24',     label: '16x24" Poster',       price: 3000,  framed: false, material: 'poster', shortIn: 16, longIn: 24, ratio: 1.5, minDpi: 150 },
];
// 🔴 Printify posters. Same switch as PRINTIFY_ON in index.html: both stay false until Stuart says they can go on sale.
// Postcards are left out of the pages and feeds built from this file: they aren't wall art and ship within the US only.
const PRINTIFY_ON = false;
if (PRINTIFY_ON) {
  const now = { 'GLOBAL-BLP-8X12': 2300, 'GLOBAL-BLP-12X18': 2500, 'GLOBAL-BLP-16X24': 2700 };
  PRINT_SIZES.forEach(s => { if (now[s.sku]) s.price = now[s.sku]; });
  PRINT_SIZES.push({ sku: 'GLOBAL-BLP-24X36', label: '24x36" Poster', price: 4900, framed: false, material: 'poster', shortIn: 24, longIn: 36, ratio: 1.5, minDpi: 150 });
}
const posterPrices = PRINT_SIZES.filter(s => s.material === 'poster').map(s => s.price / 100);
const POSTERS = { range: `$${Math.min(...posterPrices)} to $${Math.max(...posterPrices)}`, paper: PRINTIFY_ON ? 'satin' : '170gsm satin' };
// paper | framed | canvas | float | poster
const sizeMaterial = s => s.material || (s.framed ? 'framed' : 'paper');
const MIN_PRINT_DPI = 200;
const RATIO_TOLERANCE = 0.06;

function sizesForPhoto(longestPx, photoRatio) {
  return PRINT_SIZES.filter(s => {
    const fitsRes = !longestPx || longestPx >= s.longIn * (s.minDpi || MIN_PRINT_DPI);
    const fitsRatio = !photoRatio || Math.abs(s.ratio - photoRatio) <= RATIO_TOLERANCE;
    return fitsRes && fitsRatio;
  });
}
// ---------------------------------------------------------------------------

const SKIP_TAGS = new Set([
  'color', 'black & white', 'b&w', 'day', 'night', 'outdoor', 'indoor',
  'interior', 'exterior', 'dramatic', 'travel', 'nature', 'architecture',
  'city', 'street', 'landscape', 'portrait',
]);

function slugify(s) {
  return String(s)
    .toLowerCase()
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function tagsArray(photo) {
  return (photo.tags || '').split(',').map(t => t.trim()).filter(Boolean);
}

function slugForPhoto(photo) {
  const raw = tagsArray(photo);
  const meaningful = raw.filter(t => !SKIP_TAGS.has(t.toLowerCase()));
  const pick = (meaningful.length ? meaningful : raw).slice(0, 3);
  let stem = slugify(pick.join('-'));
  if (!stem) stem = 'print';
  if (stem.length > 60) stem = stem.slice(0, 60).replace(/-+$/g, '');
  return `${stem}-${photo.id}`;
}

// Tokens that should render fully uppercase, not title-cased (JFK -> "JFK", not "Jfk").
const ACRONYMS = new Set([
  'jfk', 'nyc', 'usa', 'us', 'uk', 'la', 'sf', 'dc', 'uae', 'nasa', 'ufo',
]);

// Connectors that stay lowercase unless they lead the phrase, so place names
// read the way they are actually written: "Beaulieu-sur-Mer", not
// "Beaulieu-Sur-Mer"; "Saint-Paul-de-Vence", not "Saint-Paul-De-Vence".
// 'la' is deliberately NOT here — ACRONYMS already claims it for Los Angeles.
const MINOR_WORDS = new Set([
  'sur', 'de', 'du', 'des', 'le', 'les', 'et', 'and', 'of', 'the', 'van', 'von', 'da', 'di',
]);

// Title-case a tag, but uppercase any whole word that is a known acronym
// (JFK -> "JFK", not "Jfk"). Handles words separated by spaces or hyphens.
function titleCasePart(part) {
  let seenWord = false;
  return String(part).split(/(\s+|-)/).map(token => {
    if (!token || /^(\s+|-)$/.test(token)) return token;
    const lower = token.toLowerCase();
    const isFirst = !seenWord;
    seenWord = true;
    if (ACRONYMS.has(lower)) return token.toUpperCase();
    if (!isFirst && MINOR_WORDS.has(lower)) return lower;
    return token.replace(/\b\w/g, c => c.toUpperCase());
  }).join('');
}

function titleForPhoto(photo) {
  const raw = tagsArray(photo);
  const meaningful = raw.filter(t => !SKIP_TAGS.has(t.toLowerCase()));
  const parts = (meaningful.length ? meaningful : raw).slice(0, 3);
  if (!parts.length) return 'Fine Art Print';
  return parts.map(titleCasePart).join(' / ');
}

// Known location / subject / mood / medium vocab, used to build a natural
// human + agent readable description from the tag string. Kept loose: anything
// not classified just becomes a generic subject word.
const LOCATIONS = new Set(['nashville','brentwood','new york','los angeles','paris','monte carlo','versailles','washington dc','san juan','cannes','london','tokyo','beaulieu sur mer','villefranche sur mer','france','puerto rico','japan','uk','usa','monaco']);
const MOODS = new Set(['dramatic','moody','serene','vibrant','minimal','warm','cool','golden hour','blue hour']);
const MEDIA = new Set(['color','black & white','b&w']);

function classifyTags(photo) {
  const raw = tagsArray(photo);
  const lower = raw.map(t => t.toLowerCase());
  const locations = raw.filter((t, i) => LOCATIONS.has(lower[i]));
  const moods = raw.filter((t, i) => MOODS.has(lower[i]));
  const media = raw.filter((t, i) => MEDIA.has(lower[i]));
  const subjects = raw.filter((t, i) => !LOCATIONS.has(lower[i]) && !MOODS.has(lower[i]) && !MEDIA.has(lower[i]) && !SKIP_TAGS.has(lower[i]));
  return { locations, moods, media, subjects, raw };
}

// Title-case, with acronym awareness (JFK/DC/NYC stay uppercase). Shares the
// same ACRONYMS set as titleForPhoto so titles and descriptions stay consistent.
function tc(s) { return titleCasePart(s); }

// Descriptive alt text / description built from metadata. No em dashes.
function describePhoto(photo) {
  const c = classifyTags(photo);
  const subject = c.subjects.length ? c.subjects.map(tc).join(', ')
                 : (c.locations.length ? c.locations.map(tc).join(', ') : 'Fine art photograph');
  const where = c.locations.length ? ` in ${c.locations.map(tc).join(', ')}` : '';
  const medium = c.media.length ? (c.media.join(' ').toLowerCase().includes('b') && !c.media.join(' ').toLowerCase().includes('color') ? 'black and white ' : '') : '';
  const mood = c.moods.length ? `${c.moods.map(m => m.toLowerCase()).join(', ')} ` : '';
  // Alt text: short, concrete, no marketing. Stays lowercase-subject on purpose
  // (it describes the image, it is not a sentence).
  const alt = `${medium}${mood}photograph of ${subject.toLowerCase()}${where}, by Stuart Singleton`.replace(/\s+/g, ' ').trim();
  // Sentence: the SAME facts, but properly cased, for anywhere a HUMAN reads it
  // (meta description, og:description, page copy, JSON-LD). Google prints meta
  // descriptions verbatim, and "black and white photograph of abingdon" in a
  // SERP reads like a bug.
  // Cap the subject list at 3 so the meta description stays inside Google's
  // ~160-char snippet. The full list still lives in alt text and keywords.
  const subjectShort = c.subjects.length ? c.subjects.slice(0, 3).map(tc).join(', ') : subject;
  const sentenceRaw = `${medium}${mood}photograph of ${subjectShort}${where}, by Stuart Singleton`.replace(/\s+/g, ' ').trim();
  const sentence = sentenceRaw.charAt(0).toUpperCase() + sentenceRaw.slice(1);
  return { subject, where, medium, mood, alt, sentence };
}

function renderURL(src, width, quality) {
  if (!src || typeof src !== 'string') return src;
  const marker = '/storage/v1/object/public/';
  const i = src.indexOf(marker);
  if (i === -1) return src;
  const rest = src.slice(i + marker.length);
  const q = quality != null ? quality : 80;
  return src.slice(0, i) + '/storage/v1/render/image/public/' + rest +
    `?width=${width}&quality=${q}&resize=contain`;
}

// Supabase reads with a timeout and retries. One upstream blip (504, 503, 429,
// a dropped socket) used to fail the whole CI rebuild. Since 2026-11-13 the database
// has had slow spells lasting several minutes, which outlasted the old ~3 minute
// window, so each call now gets 7 tries, 30s each, with waits of 5s up to 4 min
// (about 10 minutes in all, inside the job's 20 minute limit). 4xx other than 429
// are real errors and fail straight away.
async function supaFetch(url, opts = {}, label = 'supabase') {
  const waits = [5000, 15000, 45000, 90000, 120000, 240000];
  let lastErr;
  for (let attempt = 0; attempt <= waits.length; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 30000);
    let res;
    try {
      res = await fetch(url, { ...opts, signal: ctrl.signal });
    } catch (e) {
      lastErr = e.name === 'AbortError' ? new Error(`${label} fetch timed out after 30s`) : e;
    } finally {
      clearTimeout(t);
    }
    if (res) {
      if (res.ok) return res;
      lastErr = new Error(`${label} fetch ${res.status}: ${(await res.text()).slice(0, 200)}`);
      if (res.status < 500 && res.status !== 429) throw lastErr; // real error, don't retry
    }
    if (attempt < waits.length) {
      console.warn(`${lastErr.message} (try ${attempt + 1}/${waits.length + 1}), retrying in ${waits[attempt] / 1000}s`);
      await new Promise(r => setTimeout(r, waits[attempt]));
    }
  }
  throw lastErr;
}

// Pull for-sale photos + their largest-available dimensions. Master dims win;
// otherwise the largest preview/bordered asset. This mirrors the buy modal's
// "measure the master, fall back to the web file" behaviour.
async function fetchCatalog() {
  const headers = { apikey: SUPA_KEY, authorization: `Bearer ${SUPA_KEY}` };

  const photosRes = await supaFetch(
    `${SUPA_URL}/rest/v1/photos?select=id,tags,camera,src,span,mockup_url,for_sale,hidden,title,description,place,region,country,landmark` +
    `&for_sale=eq.true&hidden=eq.false&order=sort_order.asc,created_at.desc`,
    { headers }, 'photos');
  const photos = await photosRes.json();

  // photo_assets has far more rows than one REST response returns, so read it in id order,
  // one page at a time, until a page comes back empty. A photo whose rows were cut off used
  // to have no size on record and was listed in every size, including ones checkout refuses.
  const assets = [];
  for (let lastId = 0; ;) {
    const assetsRes = await supaFetch(
      `${SUPA_URL}/rest/v1/photo_assets?select=id,photo_id,variant,width,height,is_print_default` +
      `&id=gt.${lastId}&order=id.asc&limit=1000`,
      { headers }, 'assets');
    const page = await assetsRes.json();
    if (!Array.isArray(page) || page.length === 0) break;
    assets.push(...page);
    lastId = page[page.length - 1].id;
  }

  // Resolve best dims per photo. Prefer print-master; else largest of anything.
  const masterByPhoto = {};
  const bestAnyByPhoto = {};
  for (const a of assets) {
    if (!a.width || !a.height) continue;
    const longest = Math.max(a.width, a.height);
    if (a.variant === 'print-master') {
      const cur = masterByPhoto[a.photo_id];
      if (!cur || longest > Math.max(cur.width, cur.height)) masterByPhoto[a.photo_id] = a;
    }
    const curAny = bestAnyByPhoto[a.photo_id];
    if (!curAny || longest > Math.max(curAny.width, curAny.height)) bestAnyByPhoto[a.photo_id] = a;
  }

  const noDims = photos.filter(p => !masterByPhoto[p.id] && !bestAnyByPhoto[p.id]).map(p => p.id);
  if (noDims.length) console.warn(`catalog: ${noDims.length} for-sale photos have no measured size: ${noDims.slice(0, 20).join(',')}`);
  console.log(`catalog: read ${assets.length} photo_assets rows`);

  const items = photos.map(p => {
    const master = masterByPhoto[p.id] || null;
    const best = master || bestAnyByPhoto[p.id] || null;
    const dims = best ? { w: best.width, h: best.height } : null;
    const longestPx = dims ? Math.max(dims.w, dims.h) : null;
    const ratio = dims ? (Math.max(dims.w, dims.h) / Math.min(dims.w, dims.h)) : null;

    const offered = sizesForPhoto(longestPx, ratio);
    const prices = offered.map(s => s.price);
    const priceRange = prices.length
      ? { min: Math.min(...prices), max: Math.max(...prices) }
      : null;

    const slug = slugForPhoto(p);
    const desc = describePhoto(p);
    // photos.title / photos.description (written per photo, editable in the DB) win over the
    // tag-built fallbacks. The slug still comes from tags, so editing a title never moves a URL.
    const dbDesc = (p.description || '').trim().replace(/\.\s*$/, '');
    // "Nashville, Tennessee" / "San Juan, Puerto Rico" / "Eze, French Riviera, France" / "Paris, France"
    const locBits = (p.country === 'United States' ? [p.place, p.region]
      : p.region === 'Île-de-France' ? [p.place, p.country]
      : [p.place, p.region, p.country]).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i);

    return {
      id: p.id,
      slug,
      title: (p.title || '').trim() || titleForPhoto(p),
      description: dbDesc || desc.alt,     // image alt text
      sentence: dbDesc || desc.sentence,   // human-facing, properly cased, no trailing period
      place: p.place || null,
      region: p.region || null,
      country: p.country || null,
      landmark: p.landmark || null,
      locationLine: locBits.join(', ') || null,
      hasCopy: !!((p.title || '').trim() && dbDesc),
      tags: tagsArray(p),
      camera: p.camera || null,
      src: p.src,
      ogImage: renderURL(p.src, 1200, 80),
      heroImage: renderURL(p.src, 1000, 82),
      pPage: `${SITE}/p?id=${p.id}`,
      printPage: `${SITE}/print/${slug}`,
      // Dimensions only when truthful (a real measured master/preview exists).
      hasMaster: !!master,
      pixelWidth: dims ? dims.w : null,
      pixelHeight: dims ? dims.h : null,
      aspectRatio: dims ? `${dims.w}:${dims.h}` : null,
      aspectRatioDecimal: ratio ? Number(ratio.toFixed(4)) : null,
      offeredSizes: offered.map(s => ({ sku: s.sku, label: s.label.replace(/"/g, 'in'), framed: s.framed, material: sizeMaterial(s), priceUSD: +(s.price / 100).toFixed(2) })),
      priceRangeUSD: priceRange ? { min: +(priceRange.min / 100).toFixed(2), max: +(priceRange.max / 100).toFixed(2) } : null,
      availability: offered.length ? 'InStock' : 'PreOrder',
      printReady: offered.length > 0,
    };
  });

  numberDuplicateTitles(items);

  return { site: SITE, items, generatedAt: new Date().toISOString() };
}

// titleForPhoto() names a photo from its first three meaningful tags, so any two
// photos shot in the same place with the same tags get byte-identical titles AND
// descriptions. Measured 2026-08-18: 96 of 144 print pages collided, in 32 groups,
// with "Paris / Europe / France" and "JFK / New York / Hotels" eight deep each.
// Google picks one page per group and suppresses the rest, so two thirds of the
// catalog was competing with itself.
//
// Fine art numbers its editions, so the fix is the convention rather than an
// invention: the first photo in a colliding group keeps the bare title, the rest
// become "No. 2", "No. 3". Ordered by photo id so the numbering is stable across
// regenerations — a title must never shuffle between two builds.
//
// Slugs are deliberately untouched. They already carry the photo id
// (beaulieu-sur-mer-europe-france-345), so every URL and canonical stays exactly
// as indexed today: no redirects, no churn, only the title and description move.
function numberDuplicateTitles(items) {
  // Pass 1 — titles.
  numberBy(items, it => it.title, (it, n) => {
    it.seriesNo = n;
    it.title += ` No. ${n}`;
    // The description is generated from the same tags and collides identically,
    // so it has to carry the number too or the SERP snippet is still a duplicate.
    if (it.sentence) it.sentence += ` No. ${n}`;
    if (it.description) it.description += ` No. ${n}`;
  });

  // Pass 2 — descriptions that STILL collide.
  // Titles and descriptions are built from the same tags by different rules, so
  // they do not collide in lockstep: "Dark / Nashville" and "Nashville / Dark" are
  // two distinct titles that both describe as "Photograph of Dark in Nashville".
  // Pass 1 never sees those because the titles already differ. Measured after
  // pass 1: 0 duplicate titles, 11 duplicate descriptions still standing.
  //
  // 🔴 This is a uniqueness sweep, NOT another group-and-number pass, and the
  // difference is load-bearing. Grouping here collided with pass 1's own output:
  // an item numbered "No. 2" by its title group and a different item numbered
  // "No. 2" by its description group ended up byte-identical, which left 6
  // duplicates behind while appearing to work. Checking each result against
  // everything already emitted is the only version that actually terminates unique.
  const seen = new Set();
  for (const it of [...items].sort((a, b) => Number(a.id) - Number(b.id))) {
    const base = it.sentence || it.description;
    if (!base) continue;
    if (!seen.has(base)) { seen.add(base); continue; }
    let n = 2;
    while (seen.has(`${base} No. ${n}`)) n++;
    seen.add(`${base} No. ${n}`);
    if (it.sentence) it.sentence += ` No. ${n}`;
    if (it.description) it.description += ` No. ${n}`;
  }
}

// Groups by `key`, and for any group of 2+ leaves the first alone and calls
// `mark` on the rest with 2, 3, ... Sorted by photo id so numbering is stable
// across regenerations — a title must never shuffle between two builds.
function numberBy(items, key, mark) {
  const groups = new Map();
  for (const it of items) {
    const k = key(it);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => Number(a.id) - Number(b.id));
    group.forEach((it, i) => { if (i > 0) mark(it, i + 1); });
  }
}

// Active Print Sets from mr.manager (print_sets table; anon can read rows where active = true).
// Returns { [photoId]: [{ name, slug, family }] } in set-creation order. Throws on failure so a
// feed never ships with set labels silently missing (CI keeps the last good feed instead).
async function fetchActiveSets() {
  const headers = { apikey: SUPA_KEY, authorization: `Bearer ${SUPA_KEY}` };
  const r = await supaFetch(`${SUPA_URL}/rest/v1/print_sets?select=name,slug,family,photo_ids&active=eq.true&order=created_at.asc`, { headers }, 'print_sets');
  const byPhoto = {};
  for (const set of await r.json()) {
    for (const pid of set.photo_ids || []) (byPhoto[String(pid)] ||= []).push({ name: set.name, slug: set.slug, family: set.family });
  }
  return byPhoto;
}

module.exports = {
  POSTERS,
  fetchCatalog, fetchActiveSets, PRINT_SIZES, MIN_PRINT_DPI, RATIO_TOLERANCE, sizesForPhoto, sizeMaterial,
  slugForPhoto, titleForPhoto, describePhoto, classifyTags, renderURL, SITE,
  supaFetch, SUPA_URL, SUPA_KEY,
};

if (require.main === module) {
  fetchCatalog().then(c => {
    console.log(JSON.stringify(c, null, 2));
  }).catch(e => { console.error(e); process.exit(1); });
}
