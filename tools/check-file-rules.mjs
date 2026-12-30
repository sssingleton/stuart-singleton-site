#!/usr/bin/env node
/* Enforces the rules that file names state. Runs on every pull request (.github/workflows/file-rules.yml).
     node tools/check-file-rules.mjs [base]     base = commit to compare with (default: where this branch left origin/main)
   1. Frozen:    a file or folder with .v<N> in its name can be added, never changed or removed.
   2. Generated: a generated file matches its source, or changes only together with its generator.
   3. One source: a function with .v<N> snapshots has no unversioned copy that looks current.
   4. Numbered:  Conversations run 01, 02, 03 with no gaps, and each post shows the same number everywhere.
   5. One switch: PRINTIFY_ON says the same in the shop and in the catalog the feeds are built from. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit'] });
const ROOT = sh('git', ['rev-parse', '--show-toplevel']).trim();
const git = (...args) => sh('git', args, ROOT);
const base = process.argv[2] || git('merge-base', 'origin/main', 'HEAD').trim();
const SNAPSHOTS = '_edge_fn_snapshots/';

const errors = [];
const fail = (file, rule, fix) => errors.push({ file, rule, fix });

/* What changed since base, uncommitted edits included. No rename detection: a rename is a removal plus an addition. */
const diff = git('diff', '--no-renames', '--name-status', '-z', base).split('\0');
const changed = [];
for (let i = 0; i + 1 < diff.length; i += 2) changed.push({ status: diff[i], file: diff[i + 1] });
const changedFiles = new Set(changed.map(c => c.file));
const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(f => f && fs.existsSync(path.join(ROOT, f)));
/* Where the branch left main, spelled out so the command works in any clone. CI's own base only exists in CI. */
const restore = f => `git checkout $(git merge-base origin/main HEAD) -- "${f}"`;

/* ---- 1. Frozen snapshots ---- */
const isFrozen = f => /\.v\d+(\.|\/|$)/.test(f) || (f.startsWith(SNAPSHOTS) && /[._-]v\d+(\.|\/|$)/.test(f));
const inOldSnapshotFolder = f => {
  const folder = (f.match(/^(.*?\.v\d+[^/]*)\//) || [])[1];
  return folder && git('ls-tree', '--name-only', base, '--', folder).trim() !== '';
};
for (const { status, file } of changed) {
  if (status === 'A' && inOldSnapshotFolder(file)) {
    fail(file, 'Frozen snapshot: this folder records what was deployed, so nothing can be added to it later.',
      'move the file into a new folder with the next version number.');
  } else if (status !== 'A' && isFrozen(file)) {
    fail(file, 'Frozen snapshot: a file with a version in its name is a record of what was deployed. Add new versions, never change or remove old ones.',
      `${restore(file)}   then save your version as a new file with the next version number.`);
  }
}

/* ---- 2a. Generated from files in this repo: rebuild in a temp folder and compare ---- */
const LAB = 'tools/heliograph-mcp/';
const BUILT = [
  { out: 'api/_lib/heliograph-core.js', from: 'labs/heliograph/core.js', by: LAB + 'build.js' },
  { out: 'api/_lib/tz-lookup.js', from: 'labs/heliograph/tz.js', by: LAB + 'build.js' },
  { out: 'api/_lib/sunbalance-night-pack.js', from: 'labs/heliograph/core.js', by: LAB + 'night-pack.js' },
];
const read = f => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { return null; } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'file-rules-'));
try {
  for (const f of new Set(BUILT.flatMap(b => [b.from, b.by]))) {
    if (!fs.existsSync(path.join(ROOT, f))) continue; // its generator then fails, and is reported below
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
  }
  const broken = new Set();
  for (const by of new Set(BUILT.map(b => b.by))) {
    try { sh('node', [path.join(tmp, by)], tmp); } catch { broken.add(by); }
  }
  for (const by of broken) fail(by, 'Generated files: this generator must run without errors.', `run: node ${by}   and fix the error it prints.`);
  for (const { out, from, by } of BUILT.filter(b => !broken.has(b.by))) {
    if (read(out) !== fs.readFileSync(path.join(tmp, out), 'utf8')) {
      fail(out, `Generated file: it must match what ${by} builds from ${from}.`, `make the change in ${from}, then run: node ${by}`);
    }
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }

/* The Sun Pack is built from .xmp files outside this repo, so its header carries a hash of the rest. */
const PACK = 'api/_lib/sunbalance-pack.js';
const [, stamp, body] = (read(PACK) || '').match(/^\/\*.*sha256:([0-9a-f]{64}) \*\/\n([\s\S]*)$/) || [];
if (!stamp || createHash('sha256').update(body).digest('hex') !== stamp) {
  fail(PACK, `Generated file: it was edited by hand instead of built by ${LAB}build.js.`,
    `${restore(PACK)}   or change the pack itself, then run: node ${LAB}build.js "<heliograph-sun-pack folder>"`);
}

/* ---- 2b. Generated from the photos table: output changes only with its generator ----
   The rebuild workflow pushes straight to main, so its own commits never pass through here.
   A new output in rebuild-shop-feeds.yml needs a line here too. */
const FROM_PHOTOS = [
  { out: /^(feed-img\/.*|(meta|pinterest|tiktok)-catalog\.csv|catalog-titles\.json)$/, by: ['generate-feeds.js', 'catalog-data.js', 'product-copy.json'] },
  { out: /^(print\/.*|prints\.html)$/, by: ['generate-print-pages.js', 'catalog-data.js'] },
  { out: /^(collections\/.*|collections\.html)$/, by: ['generate-collection-pages.js', 'generate-print-pages.js', 'catalog-data.js'] },
  { out: /^catalog\.json$/, by: ['generate-catalog.js', 'catalog-data.js'] },
  { out: /^music\/prints\.js$/, by: ['generate-music-prints.js', 'tools/music/beats.json', 'catalog-data.js'] },
  { out: /^gallery\.json$/, by: ['generate-gallery.js', 'catalog-data.js'] },
  { out: /^labs\/photo-web\/web\.json$/, by: ['generate-photo-web.js', 'tools/photo-web/build.py', 'catalog-data.js'] },
  { out: /^(sitemap\.xml|robots\.txt)$/, by: ['generate-sitemap.js'] },
];
for (const { file } of changed) {
  const g = FROM_PHOTOS.find(x => x.out.test(file));
  if (g && !g.by.some(b => changedFiles.has(b))) {
    fail(file, `Generated file: built by ${g.by[0]} from the photos table, so a hand edit is lost at the next rebuild.`,
      `${restore(file)}   (or delete it if it is new). Then change ${g.by[0]} or the photos table. The rebuild does the rest: every 6 hours, or now from Actions > Rebuild shop feeds.`);
  }
}

/* ---- 3. One current source per edge function ---- */
const isCode = f => /\.(ts|js|mjs)$/.test(f);
const versioned = f => /\.v\d+(\.|\/|$)/.test(f);
const functions = new Set(files.filter(f => f.startsWith(SNAPSHOTS) && isCode(f) && versioned(f))
  .map(f => f.slice(SNAPSHOTS.length).split('/')[0].split('.')[0]));
for (const file of files) {
  if (!isCode(file) || versioned(file)) continue;
  const fn = file.split('/').map(s => s.split('.')[0]).find(s => functions.has(s));
  if (fn) {
    fail(file, `One source per function: ${fn} has versioned snapshots, so an unversioned copy looks current when it may not be.`,
      `if this is what is deployed, save it as ${SNAPSHOTS}${fn}.v<N>.ts and log it in VERSIONS.md. Otherwise delete it.`);
  }
}

/* ---- 4. Conversations numbers: no gaps, and the same number on the card, the page and the share preview ---- */
const HUB = 'conversations/index.html', SCENES = 'tools/og-motion/posts.html';
const hub = read(HUB) || '', scenes = read(SCENES) || '';
const pad = n => String(n).padStart(2, '0');
const numbers = new Map([...hub.matchAll(/<article class="card[\s\S]*?<\/article>/g)].map(([c]) =>
  [(c.match(/href="\/conversations\/([a-z0-9-]+)"/) || [])[1], (c.match(/<span>No\. (\d+)<\/span>/) || [])[1]]));
const inOrder = [...numbers.values()].sort();
if (!inOrder.length || inOrder.some((n, i) => n !== pad(i + 1))) {
  fail(HUB, `Conversations are numbered 01, 02, 03 with no gaps or repeats. The cards have: ${inOrder.map(n => n || 'none').join(', ') || 'no numbers'}.`,
    'renumber the cards. If a post became a guide, move the later posts down, on their pages, slides and share previews too.');
}
for (const [, n, slug] of hub.matchAll(/<p class="k">No\. (\d+)[\s\S]*?href="\/conversations\/([a-z0-9-]+)"/g)) {
  if (n !== numbers.get(slug)) fail(HUB, `Conversations number: "Start here" says ${n} for ${slug}, its card says ${numbers.get(slug) || 'nothing'}.`, 'use the same number in both.');
}
for (const file of files.filter(f => /^conversations\/[^/]+\/index\.html$/.test(f))) {
  const slug = file.split('/')[1], page = read(file);
  const shown = [...page.matchAll(/Conversations No\. (\d+)|<span>No\. (\d+)<\/span>/g)].map(m => m[1] || m[2]);
  if (!shown.length && !numbers.has(slug)) continue; // the glossary has no number
  const want = numbers.get(slug);
  if (!shown.length || shown.some(n => n !== want)) {
    fail(file, `Conversations number: the card on /conversations says ${want || 'nothing'}, this page says ${[...new Set(shown)].join(', ') || 'nothing'}.`, 'use the same number in both.');
  }
  const scene = (scenes.match(new RegExp(`'${slug}':\\{no:'(\\d+)'`)) || [])[1];
  if (scene && scene !== want) {
    fail(SCENES, `Conversations number: the share preview for ${slug} says ${scene}, its card says ${want || 'nothing'}.`,
      `fix the number there, then run: node tools/og-motion/render.mjs <new version> ${slug}   and update the page's og tags.`);
  }
}

/* ---- 5. The Printify switch lives in two files ---- */
const switches = ['index.html', 'catalog-data.js'].map(f => ((read(f) || '').match(/^(?:var|const) PRINTIFY_ON = (true|false);/m) || [])[1]);
if (!switches[0] || switches[0] !== switches[1]) {
  fail('catalog-data.js', `PRINTIFY_ON is ${switches[0] || 'missing'} in index.html and ${switches[1] || 'missing'} here.`, 'give both the same value, or the shop and its feeds show different prices.');
}

for (const e of errors.slice(0, 30)) console.error(`\n✗ ${e.file}\n  Rule: ${e.rule}\n  Fix:  ${e.fix}`);
if (errors.length > 30) console.error(`\n…and ${errors.length - 30} more.`);
if (errors.length) { console.error(`\n${errors.length} file rule problem(s).`); process.exit(1); }
console.log(`File rules OK (${changed.length} changed files, ${functions.size} functions with snapshots).`);
