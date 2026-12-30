#!/usr/bin/env node
/**
 * generate-gallery.js
 * ----------------------------------------------------------------------------
 * Builds /gallery.json: a saved copy of what the gallery and shop need to draw
 * (public photos, their order, print-master pixel sizes, active print sets).
 * index.html draws from this file straight away, then corrects itself from
 * /api/gallery in the background, so a slow or sleeping database no longer holds up the
 * page. What goes in both is decided in one place, api/_lib/gallery.mjs.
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

async function main() {
  const { buildGallery } = await import('./api/_lib/gallery.mjs');
  const getJson = async (pathAndQuery, label) => (await supaFetch(`${SUPA_URL}/rest/v1/${pathAndQuery}`, { headers }, label)).json();
  const { photos, order, sets } = await buildGallery(getJson, fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'));

  // A database hiccup can answer with too little. Never replace a good copy with a stub.
  let had = 0;
  try { had = JSON.parse(fs.readFileSync(OUT, 'utf8')).photos.length; } catch (e) { /* first run */ }
  if (photos.length < had * 0.8) throw new Error(`only ${photos.length} photos came back (had ${had}). Not writing.`);

  const lines = (list) => '[\n' + list.map(x => JSON.stringify(x)).join(',\n') + '\n]';
  fs.writeFileSync(OUT, `{"photos":${lines(photos)},\n"order":${JSON.stringify(order)},\n"sets":${lines(sets)}}\n`);
  console.log(`Wrote gallery.json: ${photos.length} photos, ${order.length} in order, ${sets.length} sets.`);
}

main().catch(e => { console.error(e); process.exit(1); });
