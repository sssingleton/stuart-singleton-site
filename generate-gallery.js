#!/usr/bin/env node
/**
 * generate-gallery.js
 * ----------------------------------------------------------------------------
 * Builds /gallery.json: a saved copy of what the gallery and shop need to draw
 * (public photos, their order, print-master pixel sizes, active print sets).
 * index.html draws from this file straight away, then checks the live database in
 * the background, so a slow or sleeping database no longer holds up the page.
 *
 * Public photos only, and only the columns the page draws with. This file is
 * committed to a public repo, so tags that name people are left out.
 *
 * One photo per line and no date stamp, so an unchanged library writes an
 * identical file and a new photo is a one-line diff.
 *
 * Run from repo root:  node generate-gallery.js
 */
const fs = require('fs');
const path = require('path');
const { supaFetch, SUPA_URL, SUPA_KEY } = require('./catalog-data.js');

const OUT = path.join(__dirname, 'gallery.json');
const headers = { apikey: SUPA_KEY, authorization: `Bearer ${SUPA_KEY}` };

async function readAll(pathAndQuery, label) {
  const out = [];
  for (;;) {
    const sep = pathAndQuery.includes('?') ? '&' : '?';
    const res = await supaFetch(`${SUPA_URL}/rest/v1/${pathAndQuery}${sep}limit=1000&offset=${out.length}`, { headers }, label);
    const page = await res.json();
    if (!Array.isArray(page)) throw new Error(`${label}: unexpected answer`);
    out.push(...page);
    if (page.length < 1000) return out;
  }
}

// The people list lives in index.html (TAG_GROUPS); read it there so there is one copy.
function peopleTags() {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const m = html.match(/key: 'people',[^\n]*?tags: \[([^\]]*)\]/);
  const names = m ? [...m[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map(x => x[1].replace(/\\(.)/g, '$1').toLowerCase()) : [];
  if (!names.length) throw new Error('people tag list not found in index.html: refusing to publish tags unfiltered');
  return new Set(names);
}

async function main() {
  const people = peopleTags();
  // Same order as loadPhotos() in index.html.
  const rows = await readAll('photos?select=id,src,tags,span,camera,for_sale,mockup_url,mockup_frame_black,mockup_frame_white,mockup_frame_natural,img_w,img_h,title' +
    '&hidden=eq.false&order=sort_order.asc,created_at.desc,id.asc', 'photos');
  const rank = await readAll('rpc/gallery_photo_order?order=pos.asc,photo_id.asc', 'gallery order');
  const masters = await readAll('photo_assets?select=photo_id,width,height&variant=eq.print-master&order=id.asc', 'masters');
  const sets = await readAll('print_sets?select=name,slug,photo_ids,family,sort,created_at,active,cover_photo_id' +
    '&active=eq.true&order=sort.asc,created_at.desc,slug.asc', 'print sets');

  // A database hiccup can answer with too little. Never replace a good copy with a stub.
  let had = 0;
  try { had = JSON.parse(fs.readFileSync(OUT, 'utf8')).photos.length; } catch (e) { /* first run */ }
  if (!rows.length || rows.length < had * 0.8) throw new Error(`only ${rows.length} photos came back (had ${had}). Not writing.`);

  const master = {};
  for (const a of masters) if (a.width && a.height) master[a.photo_id] = a;

  const photos = rows.map(p => {
    const tags = (p.tags || '').split(',').map(t => t.trim()).filter(t => t && !people.has(t.toLowerCase())).join(', ');
    const o = { ...p, tags, hidden: false };
    if (master[p.id]) { o.masterW = master[p.id].width; o.masterH = master[p.id].height; }
    for (const k of Object.keys(o)) if (o[k] === null || o[k] === '') delete o[k];
    return o;
  });
  const lines = (list) => '[\n' + list.map(x => JSON.stringify(x)).join(',\n') + '\n]';
  fs.writeFileSync(OUT, `{"photos":${lines(photos)},\n"order":${JSON.stringify(rank.map(r => r.photo_id))},\n"sets":${lines(sets)}}\n`);
  console.log(`Wrote gallery.json: ${photos.length} photos, ${rank.length} in order, ${sets.length} sets.`);
}

main().catch(e => { console.error(e); process.exit(1); });
