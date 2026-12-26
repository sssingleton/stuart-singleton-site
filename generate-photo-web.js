#!/usr/bin/env node
/**
 * generate-photo-web.js
 * ----------------------------------------------------------------------------
 * Keeps labs/photo-web/web.json (the drag-anywhere view at /photos/web) in step with
 * gallery.json: hidden photos leave, new ones join, and the starting map is laid out again.
 *
 * How alike the original photos are came from the private smart tags (tools/photo-web/build.py).
 * A photo added since then borrows from its nearest photos, which the public
 * similar_photos_public() call names, so this needs no secrets and no tag words get out.
 * A new photo that is not tagged yet has no near photos: it waits for a later run.
 *
 * Writes nothing when the set of photos is the same.
 *
 * Run from repo root, after generate-gallery.js:  node generate-photo-web.js [--map]
 *   --map   lay the map out again even if no photo changed
 */
const fs = require('fs');
const path = require('path');
const { supaFetch, SUPA_URL, SUPA_KEY } = require('./catalog-data.js');

const OUT = path.join(__dirname, 'labs/photo-web/web.json');
const PER_RUN = 60;   // most new photos to look up in one run, to stay light on the database
const REPEAT = .9;    // likeness score at which a new photo shares a tile with its twin
const NEAR = 6;       // photos a new one borrows from

const web = JSON.parse(fs.readFileSync(OUT, 'utf8'));
const gallery = JSON.parse(fs.readFileSync(path.join(__dirname, 'gallery.json'), 'utf8'));
const KINDS = Object.keys(web.vec);

/* ---- unpack: one record per photo, linked by id ---- */
const recs = web.ids.map((id, i) => {
  const r = { id, tint: web.tint.substr(i * 6, 6), vec: {}, bw: false, groups: { place: new Set(), subject: new Set(), color: new Set() } };
  for (const k of KINDS) {
    const [dim, b64] = web.vec[k];
    r.vec[k] = Array.from(new Int8Array(Uint8Array.from(Buffer.from(b64, 'base64')).buffer, i * dim, dim), x => x / 127);
  }
  return r;
});
web.bw.forEach(i => { recs[i].bw = true; });
const groupNames = {};
for (const k in web.groups) { groupNames[k] = Object.keys(web.groups[k]); for (const g in web.groups[k]) web.groups[k][g].forEach(i => recs[i].groups[k].add(g)); }
const byId = new Map(recs.map(r => [r.id, r]));
let stacks = web.stacks.map(s => s.map(i => web.ids[i]));

/* ---- a new photo, from its nearest photos and its own public title and tags ---- */
const unit = v => { const n = Math.hypot(...v) || 1; return v.map(x => x / n); };
const blend = (list, k) => unit(web.vec[k][0] ? Array.from({ length: web.vec[k][0] }, (_, d) => list.reduce((s, [r, w]) => s + r.vec[k][d] * w, 0)) : []);

function placesOf(p) {
  const tags = (p.tags || '').toLowerCase().split(',').map(t => t.trim());
  const title = ' ' + (p.title || '').toLowerCase().replace(/è/g, 'e').replace(/[^a-z0-9]+/g, ' ') + ' ';
  // 'nice' is a word as well as a town, so it only counts as a tag
  const found = new Set(groupNames.place.filter(g => tags.includes(g) || (g !== 'nice' && title.includes(` ${g} `))));
  for (const g of [...found]) {                       // Paris brings France with it, as it does for the photos already there
    const there = recs.filter(r => r.groups.place.has(g));
    for (const up of groupNames.place) if (there.length && there.filter(r => r.groups.place.has(up)).length >= there.length * .95) found.add(up);
  }
  return found;
}

function learn(p, similar) {
  const near = similar.filter(s => byId.has(s.photo_id) && s.score > 0).slice(0, NEAR).map(s => [byId.get(s.photo_id), s.score ** 4]);
  if (near.length < 3) return null;
  const total = near.reduce((s, [, w]) => s + w, 0), most = test => near.reduce((s, [r, w]) => s + (test(r) ? w : 0), 0) >= total / 2;
  const r = { id: p.id, tint: near[0][0].tint, vec: {}, groups: { place: placesOf(p), subject: new Set(), color: new Set() } };
  for (const k of KINDS) r.vec[k] = blend(near, k);
  const same = recs.filter(q => q.groups.place.size === r.groups.place.size && [...r.groups.place].every(g => q.groups.place.has(g)));
  r.vec.place = r.groups.place.size && same.length ? same[0].vec.place.slice() : r.groups.place.size ? r.vec.place : r.vec.place.map(() => 0);
  const tags = (p.tags || '').toLowerCase().split(',').map(t => t.trim());
  r.bw = tags.includes('black & white') || (!tags.includes('color') && most(q => q.bw));
  for (const g of groupNames.subject) if (most(q => q.groups.subject.has(g))) r.groups.subject.add(g);
  if (r.bw) r.groups.color.add('black & white');
  else for (const g of groupNames.color) if (g !== 'black & white' && most(q => q.groups.color.has(g))) r.groups.color.add(g);
  return r;
}

/* ---- the map: photos settle beside photos like them, on a grid whose edges wrap round ---- */
function assign(cost, n) {                            // cheapest one-to-one match (Jonker-Volgenant); returns the row for each column
  const u = new Float64Array(n + 1), v = new Float64Array(n + 1), row = new Int32Array(n + 1), way = new Int32Array(n + 1);
  for (let i = 1; i <= n; i++) {
    row[0] = i; let j0 = 0; const min = new Float64Array(n + 1).fill(Infinity), used = new Uint8Array(n + 1);
    do {
      used[j0] = 1; const i0 = row[j0], at = (i0 - 1) * n; let delta = Infinity, j1 = 0;
      for (let j = 1; j <= n; j++) if (!used[j]) {
        const c = cost[at + j - 1] - u[i0] - v[j];
        if (c < min[j]) { min[j] = c; way[j] = j0; }
        if (min[j] < delta) { delta = min[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j++) if (used[j]) { u[row[j]] += delta; v[j] -= delta; } else min[j] -= delta;
      j0 = j1;
    } while (row[j0]);
    do { const j1 = way[j0]; row[j0] = row[j1]; j0 = j1; } while (j0);
  }
  return Array.from({ length: n }, (_, j) => row[j + 1] - 1);
}

function lab(hex) {
  const c = [0, 2, 4].map(k => parseInt(hex.substr(k, 2), 16) / 255).map(x => x > .04045 ? ((x + .055) / 1.055) ** 2.4 : x / 12.92);
  const f = [[.4124, .3576, .1805, .9505], [.2126, .7152, .0722, 1], [.0193, .1192, .9505, 1.089]].map(m => (c[0] * m[0] + c[1] * m[1] + c[2] * m[2]) / m[3]).map(x => x > .008856 ? Math.cbrt(x) : 7.787 * x + 16 / 116);
  return [116 * f[1] - 16, 500 * (f[0] - f[1]), 200 * (f[1] - f[2])];
}

function layMap(leads, rankOf) {
  const M = leads.length, W = { color: 1.05, subject: .8, place: .45, mood: .35 };
  let cols = 28, rows = Math.ceil(M / 28), bestShape = Infinity;
  for (let c = 24; c < 60; c++) { const r = Math.ceil(M / c), s = (c * r - M) / 20 + Math.abs(c / r - 1) * 4; if (s < bestShape) { bestShape = s; cols = c; rows = r; } }
  const n = cols * rows, feats = leads.map(r => [...KINDS.flatMap(k => r.vec[k].map(x => x * W[k])), ...lab(r.tint).map(x => x / 100 * .9), r.bw ? .5 : 0]);
  const D = feats[0].length, F = new Float64Array(n * D), avg = feats[0].map((_, d) => feats.reduce((s, f) => s + f[d], 0) / M);
  for (let i = 0; i < n; i++) F.set(feats[i] || avg, i * D);
  const spread = a => { const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length); };
  const wide = spread(F), size = Array.from({ length: n }, (_, i) => { let s = 0; for (let d = 0; d < D; d++) s += F[i * D + d] ** 2; return s; });

  let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  let grid = Array.from({ length: n }, (_, i) => i); for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [grid[i], grid[j]] = [grid[j], grid[i]]; }
  const soften = (src, len, step, lines, radius) => {  // blur along one direction, wrapping at the edges
    const kern = []; const R = Math.ceil(radius * 3); for (let k = -R; k <= R; k++) kern.push(Math.exp(-k * k / (2 * radius * radius)));
    const sum = kern.reduce((a, b) => a + b), out = new Float64Array(src.length);
    for (const start of lines) for (let p = 0; p < len; p++) for (let k = -R; k <= R; k++) {
      const from = (start + ((p + k) % len + len) % len * step) * D, to = (start + p * step) * D, w = kern[k + R] / sum;
      for (let d = 0; d < D; d++) out[to + d] += src[from + d] * w;
    }
    return out;
  };
  const across = Array.from({ length: rows }, (_, y) => y * cols), down = Array.from({ length: cols }, (_, x) => x);
  for (let radius = cols / 3; radius > .6; radius *= .86) {
    let m = new Float64Array(n * D); for (let k = 0; k < n; k++) m.set(F.subarray(grid[k] * D, grid[k] * D + D), k * D);
    m = soften(soften(m, cols, 1, across, radius), rows, cols, down, radius);
    const mid = avg.map((_, d) => { let s = 0; for (let k = 0; k < n; k++) s += m[k * D + d]; return s / n; });
    for (let k = 0; k < n; k++) for (let d = 0; d < D; d++) m[k * D + d] -= mid[d];
    const gain = wide / (spread(m) + 1e-9); for (let k = 0; k < m.length; k++) m[k] *= gain;
    const cost = new Float64Array(n * n);
    for (let k = 0; k < n; k++) {
      let s = 0; for (let d = 0; d < D; d++) s += m[k * D + d] ** 2;
      for (let i = 0; i < M; i++) { let dot = 0; for (let d = 0; d < D; d++) dot += F[i * D + d] * m[k * D + d]; cost[i * n + k] = size[i] + s - 2 * dot; }
    }
    grid = assign(cost, n);
  }

  // Opening spot: a well-ranked photo where the photos around it are bright and varied in color.
  const L = leads.map(r => lab(r.tint)); let start = 0, best = -Infinity;
  for (let k = 0; k < n; k++) {
    if (grid[k] >= M) continue; const around = [];
    for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) { const g = grid[(Math.floor(k / cols) + j + rows) % rows * cols + (k % cols + i + cols) % cols]; if (g < M) around.push(L[g]); }
    const s = spread(around.map(c => c[1])) + spread(around.map(c => c[2])) + .4 * Math.min(around.reduce((a, c) => a + c[0], 0) / around.length, 55) + .6 * (around.length - 49) - .04 * rankOf(leads[grid[k]].id);
    if (s > best) { best = s; start = k; }
  }
  return { cols, rows, start, grid: grid.map(g => g < M ? leads[g] : null) };
}

async function main() {
  const live = new Map(gallery.photos.map(p => [p.id, p]));
  if (live.size < web.ids.length * .8) throw new Error(`gallery.json has only ${live.size} photos (the web has ${web.ids.length}). Not writing.`);
  const gone = web.ids.filter(id => !live.has(id)), fresh = gallery.photos.filter(p => !byId.has(p.id));
  const headers = { apikey: SUPA_KEY, authorization: `Bearer ${SUPA_KEY}` };
  let joined = 0;
  // A different stretch of the list each run, so photos still waiting for tags never hold up the ones behind them.
  const from = fresh.length > PER_RUN ? Math.floor(Math.random() * fresh.length) : 0;
  for (const p of [...fresh.slice(from), ...fresh.slice(0, from)].slice(0, PER_RUN)) {
    const res = await supaFetch(`${SUPA_URL}/rest/v1/rpc/similar_photos_public?photo=${p.id}&lim=20`, { headers }, `photos like ${p.id}`);
    const similar = await res.json(), r = Array.isArray(similar) && learn(p, similar);
    if (!r) continue;
    const twin = similar.find(s => byId.has(s.photo_id) && live.has(s.photo_id));
    if (twin && twin.score >= REPEAT && byId.get(twin.photo_id).bw === r.bw) {
      const s = stacks.find(s => s.includes(twin.photo_id)); if (s) s.push(p.id); else stacks.push([twin.photo_id, p.id]);
    }
    recs.push(r); byId.set(r.id, r); joined++;
  }
  console.log(`Photo web: ${joined} joined, ${gone.length} left, ${fresh.length - joined} waiting for tags or the next run.`);
  if (!joined && !gone.length && !process.argv.includes('--map')) return;

  const rank = new Map(gallery.order.map((id, k) => [id, k])), rankOf = id => rank.get(id) ?? 999;
  const keep = recs.filter(r => live.has(r.id)), at = new Map(keep.map((r, i) => [r.id, i]));
  stacks = stacks.map(s => s.filter(id => at.has(id)).sort((a, b) => rankOf(a) - rankOf(b))).filter(s => s.length > 1);
  const under = new Set(stacks.flatMap(s => s.slice(1)));
  const map = layMap(keep.filter(r => !under.has(r.id)), rankOf);
  const pack = k => Buffer.from(Int8Array.from(keep.flatMap(r => r.vec[k].map(x => Math.round(Math.max(-1, Math.min(1, x)) * 127)))).buffer).toString('base64');
  const groups = {};
  for (const k in groupNames) { groups[k] = {}; for (const g of groupNames[k]) groups[k][g] = keep.flatMap((r, i) => r.groups[k].has(g) ? [i] : []); }
  fs.writeFileSync(OUT, JSON.stringify({
    ids: keep.map(r => r.id), tint: keep.map(r => r.tint).join(''), cols: map.cols, rows: map.rows, grid: map.grid.map(r => r ? at.get(r.id) : -1), start: map.start,
    vec: Object.fromEntries(KINDS.map(k => [k, [web.vec[k][0], pack(k)]])),
    bw: keep.flatMap((r, i) => r.bw ? [i] : []), groups, stacks: stacks.map(s => s.map(id => at.get(id))),
  }) + '\n');
  console.log(`Wrote web.json: ${keep.length} photos in ${keep.length - under.size} tiles on ${map.cols}x${map.rows}.`);
}

main().catch(e => { console.error(e); process.exit(1); });
