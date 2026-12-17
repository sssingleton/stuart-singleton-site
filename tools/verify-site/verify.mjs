#!/usr/bin/env node
// verify-site: drive a local copy of stuartsingleton.com (incl. /mr.manager) the way
// Stuart does, with Supabase answered from fixtures. Nothing reaches the live site or
// the real database, and no real login is used: sign-in is answered by the mock.
//
//   node tools/verify-site/verify.mjs [--route /mr.manager] [--tab review]
//        [--fixtures tools/verify-site/fixtures] [--out <dir>] [--click "<css>"]...
//
// Writes <out>/report.json (console errors, failed requests, every write the page tried
// to send to Supabase) and a full-page screenshot per step. Exit 1 on console errors.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SUPA = 'zbcdeglxwrappriwpxwt.supabase.co';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const all = (k) => args.flatMap((a, i) => (a === '--' + k ? [args[i + 1]] : []));
const route = opt('route', '/mr.manager');
const tab = opt('tab', null);
const fixtures = path.resolve(opt('fixtures', path.join(HERE, 'fixtures')));
const out = path.resolve(opt('out', path.join(process.env.TMPDIR || '/tmp', 'verify-site-' + Date.now())));
fs.mkdirSync(out, { recursive: true });

// ── CDN libraries the page needs, served locally from npm (cached in .cache/) ──
const VENDOR = [
  { match: (u) => u.host === 'cdn.jsdelivr.net' && u.pathname.includes('supabase-js'), pkg: '@supabase/supabase-js@2', file: 'dist/umd/supabase.js' },
  { match: (u) => u.host === 'cdnjs.cloudflare.com' && u.pathname.includes('/p5.js/'), pkg: 'p5@1.9.0', file: 'lib/p5.min.js' },
];
function vendored(v) {
  const dir = path.join(HERE, '.cache', v.pkg.replace(/[@/]/g, '_'));
  const f = path.join(dir, 'package', v.file);
  if (!fs.existsSync(f)) {
    fs.mkdirSync(dir, { recursive: true });
    const tgz = execFileSync('npm', ['pack', v.pkg, '--silent'], { cwd: dir }).toString().trim().split('\n').pop();
    execFileSync('tar', ['xzf', tgz], { cwd: dir });
  }
  return v.body ??= fs.readFileSync(f);
}

// ── static server with the exact-path rewrites from vercel.json ──
const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const rewrites = new Map((vercel.rewrites || []).filter(r => !/[:*(]/.test(r.source)).map(r => [r.source, r.destination]));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (rewrites.has(p)) p = rewrites.get(p);
  if (p.endsWith('/')) p += 'index.html';
  let f = path.join(ROOT, p);
  if (!f.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  if (!fs.existsSync(f) && fs.existsSync(f + '.html')) f += '.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = 'http://localhost:' + server.address().port;

// ── Supabase mock ──
const fixture = (name, dflt) => {
  const f = path.join(fixtures, name + '.json');
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : dflt;
};
const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'checker@verify.test', app_metadata: {}, user_metadata: {} };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = [b64({ alg: 'HS256', typ: 'JWT' }), b64({ sub: user.id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 }), 'mock'].join('.');
const session = { access_token: token, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'mock', user };
const writes = [];
function supabaseAnswer(req) {
  const u = new URL(req.url());
  const m = req.method();
  if (u.pathname.startsWith('/auth/v1/token') || u.pathname === '/auth/v1/user') return u.pathname === '/auth/v1/user' ? user : session;
  if (u.pathname === '/auth/v1/logout') return {};
  const rpc = u.pathname.match(/^\/rest\/v1\/rpc\/(\w+)/);
  if (rpc) {
    if (rpc[1] === 'is_site_admin') return true;
    return fixture('rpc.' + rpc[1], []);
  }
  const tbl = u.pathname.match(/^\/rest\/v1\/(\w+)/);
  if (tbl) {
    if (m !== 'GET' && m !== 'HEAD') { writes.push({ method: m, table: tbl[1], query: u.search, body: req.postData() }); return m === 'DELETE' ? [] : (safeJson(req.postData()) ?? []); }
    return fixture(tbl[1], []);
  }
  if (u.pathname.startsWith('/functions/v1/')) { writes.push({ method: m, function: u.pathname.slice(14), body: req.postData() }); return fixture('fn.' + u.pathname.slice(14), {}); }
  if (u.pathname.startsWith('/storage/v1/object/sign/')) {
    const key = u.pathname.slice('/storage/v1/object/sign/'.length);
    return { signedURL: '/object/sign/' + key + '?token=mock', signedUrl: 'https://' + SUPA + '/storage/v1/object/sign/' + key + '?token=mock' };
  }
  if (u.pathname.startsWith('/storage/v1/')) return fixture('storage', []);
  return {};
}
function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }

// ── drive it ──
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const consoleErrors = [], failed = [];
await ctx.route('**/*', async (r) => {
  const u = new URL(r.request().url());
  // Scripts the hosting platform injects on the live site (Vercel insights, Cloudflare).
  if (u.origin === base && /^\/(_vercel|cdn-cgi)\//.test(u.pathname)) return r.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
  if (u.origin === base) return r.continue();
  if (r.request().resourceType() === 'image' && (u.host === SUPA || u.host.endsWith('stuartsingleton.com'))) {
    // Placeholder picture, labelled with the file name, so layout and wiring show without real photos.
    const label = decodeURIComponent(u.pathname.split('/').pop()).replace(/[<&>"]/g, '').slice(0, 40);
    return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="100%" height="100%" fill="#3a3a3a"/><text x="50%" y="50%" fill="#ccc" font-family="monospace" font-size="20" text-anchor="middle">${label}</text></svg>` });
  }
  if (u.host === SUPA) {
    const body = supabaseAnswer(r.request());
    return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  }
  const v = VENDOR.find((x) => x.match(u));
  if (v) return r.fulfill({ status: 200, contentType: 'text/javascript', body: vendored(v) });
  if (/\.(js)$/.test(u.pathname) || r.request().resourceType() === 'script') return r.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
  return r.fulfill({ status: 204, body: '' }); // other third parties (analytics, fonts): answered empty, never contacted
});
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
page.on('requestfailed', (q) => { if (new URL(q.url()).origin === base) failed.push(q.url()); });
page.on('response', (r) => { if (r.status() >= 400 && new URL(r.url()).origin === base) failed.push(r.status() + ' ' + r.url()); });

let step = 0;
const shot = async (name) => { const f = path.join(out, `${String(++step).padStart(2, '0')}-${name}.png`); await page.screenshot({ path: f, fullPage: true }); return f; };
const shots = [];
const harnessErrors = [];
try {
await page.goto(base + route, { waitUntil: 'domcontentloaded' });
if (route === '/mr.manager') {
  await page.waitForSelector('#admin-overlay.active #admin-email', { state: 'visible', timeout: 15000 });
  await page.waitForTimeout(600);
  shots.push(await shot('login'));
  await page.fill('#admin-email', user.email);
  await page.fill('#admin-password', 'verify-site-mock');
  await page.click('#admin-login-btn');
  await page.waitForSelector('#admin-panel', { state: 'visible', timeout: 15000 });
  await page.waitForTimeout(1500);
  shots.push(await shot('signed-in'));
  if (tab) {
    await page.click(`.admin-tab[data-tab="${tab}"]`);
    await page.waitForTimeout(1500);
    shots.push(await shot('tab-' + tab));
  }
} else {
  await page.waitForTimeout(2000);
  shots.push(await shot('page'));
}
for (const sel of all('click')) {
  await page.click(sel); await page.waitForTimeout(1000);
  shots.push(await shot('click'));
}
} catch (e) {
  harnessErrors.push(e.message.split('\n')[0]);
  try { shots.push(await shot('failed')); } catch {}
}
await browser.close(); server.close();

const report = { route, tab, base, harnessErrors, consoleErrors, failedLocalRequests: failed, supabaseWrites: writes, screenshots: shots };
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
console.log(`verify-site: ${harnessErrors.length ? 'FAIL' : 'ran'}, ${shots.length} screenshots, ${consoleErrors.length} console errors, ${writes.length} attempted writes -> ${out}`);
for (const e of harnessErrors) console.log('  FAILED: ' + e.slice(0, 200));
for (const e of consoleErrors) console.log('  console: ' + e.slice(0, 200));
for (const w of writes) console.log(`  write: ${w.method} ${w.table || w.function} ${(w.body || '').slice(0, 120)}`);
process.exit(consoleErrors.length || harnessErrors.length ? 1 : 0);
