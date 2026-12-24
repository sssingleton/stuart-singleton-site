#!/usr/bin/env node
// Runs every verify.mjs command written in the feature map, so the map can't quietly go stale.
//   node tools/verify-site/check-map.mjs [page ...]     e.g. check-map.mjs prints booking
// Prints one line per command and exits 1 if any fails. Commands sit in ```bash blocks in
// .claude/skills/verify-site/references/features/<page>.md; the title is the "# " line above each.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAP = path.join(ROOT, '.claude/skills/verify-site/references/features');
const only = process.argv.slice(2);
const pages = fs.readdirSync(MAP).filter((f) => f.endsWith('.md') && f !== 'README.md').map((f) => f.slice(0, -3));
const unknown = only.filter((p) => !pages.includes(p));
if (unknown.length) { console.error('no such page: ' + unknown.join(', ') + '. Pages: ' + pages.join(', ')); process.exit(2); }

const jobs = [];
for (const page of only.length ? only : pages) {
  const text = fs.readFileSync(path.join(MAP, page + '.md'), 'utf8');
  for (const [, block] of text.matchAll(/```bash\n([\s\S]*?)```/g)) {
    let title = '';
    for (const line of block.replace(/\\\n\s*/g, ' ').split('\n')) {
      if (line.startsWith('# ')) title = line.slice(2);
      if (line.startsWith('node tools/verify-site/verify.mjs')) jobs.push({ page, title, cmd: line });
      else if (line.includes('verify.mjs')) { console.error(`${page}: this command would never run, start the line with "node tools/verify-site/verify.mjs": ${line}`); process.exit(2); }
    }
  }
}
if (!jobs.length) { console.error('no commands found in the map'); process.exit(2); }

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-map-'));
const failed = [];
async function worker(queue) {
  for (let job; (job = queue.shift());) {
    const out = path.join(outDir, `${job.page}-${job.n}`);
    const { code, log } = await new Promise((done) => {
      let log = '';
      const p = spawn('bash', ['-c', `${job.cmd} --out "$MAP_OUT"`], { cwd: ROOT, env: { ...process.env, MAP_OUT: out } });
      p.stdout.on('data', (d) => { log += d; }); p.stderr.on('data', (d) => { log += d; });
      p.on('close', (code) => done({ code, log }));
    });
    console.log(`${code ? 'FAIL' : 'ok  '} ${job.page}: ${job.title}`);
    if (code) { failed.push(job); console.log(log.split('\n').filter((l) => /FAILED|console:|verify-site: [^r]/.test(l)).map((l) => '       ' + l.trim()).join('\n') + '\n       screenshots: ' + out); }
  }
}
jobs.forEach((j, i) => { j.n = i + 1; });
const queue = [...jobs];
await Promise.all(Array.from({ length: Math.max(1, Math.min(3, os.cpus().length - 1)) }, () => worker(queue)));
console.log(`check-map: ${jobs.length - failed.length} of ${jobs.length} passed`);
process.exit(failed.length ? 1 : 0);
