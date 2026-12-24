#!/usr/bin/env node
// verify-site: drive a local copy of stuartsingleton.com (incl. /mr.manager) the way
// Stuart does, with Supabase answered from fixtures. Nothing reaches the live site or
// the real database, and no real login is used: sign-in is answered by the mock.
//
//   node tools/verify-site/verify.mjs [--route /mr.manager] [--tab review] [--phone] [--slow]
//        [--fixtures tools/verify-site/fixtures] [--out <dir>] [steps...]
//
// --phone is an iPhone 15 Pro screen with touch. --slow runs the page at a quarter speed, which
// shows races between timers and late data that a fast machine hides.
//
// Steps run in the order given, one screenshot each:
//   --click "<css>"            --fill "<css>=><value>"     --scroll "<css>"
//   --select "<css>=><value>"
//   --expect "<css>"           fails unless it is visible within 10 s
//   --expect-text "<words>"    fails unless the words are visible on the page within 10 s
//   --expect-gone "<css>"      fails unless nothing visible matches within 10 s
//   --expect-url "<path>"      fails unless the address (path and query) is exactly this
//   --expect-write "<name>" or "<name>=><text>"
//                              fails unless the page tried to send a write to that table, edge
//                              function or outside host, with <text> in its body (quotes ignored)
//
// Screenshots show the whole page, or only the visible screen on pages over 8,000 px tall
// (--scroll first to see further down). Writes <out>/report.json: console errors, failed local requests, every write the page
// tried to send to Supabase, posts to other companies (contact form), every /api call, analytics events, and localStorage at the end.
// Exit 1 on any console error, failed step or unknown option.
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
const STEPS = ['click', 'fill', 'select', 'scroll', 'expect', 'expect-text', 'expect-gone', 'expect-url', 'expect-write'];
const VALUED = ['route', 'tab', 'fixtures', 'out', ...STEPS];
// A mistyped option must stop the run: silently skipping an --expect would read as a pass.
for (let i = 0; i < args.length; i++) {
  const k = args[i].replace(/^--/, '');
  if (args[i] === '--phone' || args[i] === '--slow') continue;
  if (!args[i].startsWith('--') || !VALUED.includes(k)) { console.error('verify-site: unknown option ' + args[i]); process.exit(2); }
  if (args[i + 1] === undefined || args[i + 1].startsWith('--')) { console.error('verify-site: ' + args[i] + ' needs a value'); process.exit(2); }
  i++;
}
const steps = args.flatMap((a, i) => (a.startsWith('--') && STEPS.includes(a.slice(2)) ? [{ kind: a.slice(2), arg: args[i + 1] }] : []));
const phone = args.includes('--phone'), slow = args.includes('--slow');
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

// ── static server that routes like Vercel: redirects, then files, then rewrites in order ──
// Rules with `has`/`missing` (link-preview bots, Pinterest) are skipped: we are a normal visitor.
// middleware.js does not run here, so Conversations locks are not proven by this tool.
const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
function compile(rule) {
  const keys = [];
  const re = rule.source.replace(/[.+?^${}[\]\\]/g, '\\$&').replace(/:(\w+)(\([^)]*\))?(\*)?/g, (_, k, group, star) => { keys.push(k); return group || (star ? '(.*)' : '([^/]+)'); });
  return { re: new RegExp('^' + re + '$'), keys, to: rule.destination };
}
const visitorRules = (list) => (list || []).filter((r) => !r.has && !r.missing).map(compile);
const redirects = visitorRules(vercel.redirects), rewrites = visitorRules(vercel.rewrites);
function apply(rules, p) {
  for (const r of rules) {
    const m = p.match(r.re);
    if (m) return r.keys.reduce((to, k, i) => to.replace(new RegExp(':' + k + '\\*?'), m[i + 1]), r.to);
  }
  return null;
}
function fileFor(p) {
  const f = path.join(ROOT, p);
  if (f !== ROOT && !f.startsWith(ROOT + path.sep)) return null;
  if (!fs.existsSync(f)) return null;
  if (!fs.statSync(f).isDirectory()) return f;
  const index = path.join(f, 'index.html');
  return fs.existsSync(index) ? index : null;
}
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const moved = apply(redirects, p);
  if (moved) { res.writeHead(308, { location: moved }).end(); return; }
  const f = fileFor(p) || fileFor(apply(rewrites, p) || '/404');
  if (!f) { res.writeHead(404, { 'content-type': 'text/plain' }).end('not found: ' + p); return; }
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
const writes = [], outsidePosts = [], apiCalls = [], trackEvents = [];
// Our own serverless functions in api/. They do not run here: answers come from
// <fixtures>/api.<name>.json, and analytics events are kept so a check can read them.
function apiAnswer(req) {
  const name = new URL(req.url()).pathname.slice('/api/'.length);
  const body = safeJson(req.postData());
  if (name === 'track') { trackEvents.push(body ?? req.postData()); return {}; }
  apiCalls.push({ method: req.method(), name, body });
  return fixture('api.' + name, name === 'geo' ? { country: 'US' } : {});
}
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
    // An empty print_sets is a real answer ("no sets are active") and hides every set, so
    // without a fixture it answers with the public sets already saved in gallery.json.
    if (tbl[1] === 'print_sets') return fixture('print_sets', JSON.parse(fs.readFileSync(path.join(ROOT, 'gallery.json'), 'utf8')).sets || []);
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
const { chromium, devices } = require('playwright');
const browser = await chromium.launch();
const ctx = await browser.newContext(phone ? devices['iPhone 15 Pro'] : { viewport: { width: 1440, height: 900 } });
const consoleErrors = [], failed = [];
await ctx.route('**/*', async (r) => {
  const u = new URL(r.request().url());
  // Scripts the hosting platform injects on the live site (Vercel insights, Cloudflare).
  if (u.origin === base && /^\/(_vercel|cdn-cgi)\//.test(u.pathname)) return r.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
  if (u.origin === base && u.pathname.startsWith('/api/')) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(apiAnswer(r.request())) });
  // mr.manager's analytics tab looks for this page on purpose, before it exists.
  if (u.origin === base && u.pathname === '/audio-gear') return r.fulfill({ status: 200, contentType: 'text/html', body: '' });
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
  if (r.request().method() === 'POST') outsidePosts.push({ host: u.host, path: u.pathname, body: r.request().postData() });
  const v = VENDOR.find((x) => x.match(u));
  if (v) return r.fulfill({ status: 200, contentType: 'text/javascript', body: vendored(v) });
  if (/\.(js)$/.test(u.pathname) || r.request().resourceType() === 'script') return r.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
  return r.fulfill({ status: 204, body: '' }); // other third parties (analytics, fonts): answered empty, never contacted
});
const page = await ctx.newPage();
if (slow) await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
page.on('requestfailed', (q) => { if (new URL(q.url()).origin === base) failed.push(q.url()); });
page.on('response', (r) => { if (r.status() >= 400 && new URL(r.url()).origin === base) failed.push(r.status() + ' ' + r.url()); });

let step = 0;
// The whole page, unless it is too long to read (the shop is 46,000 px): then what is on screen.
const shot = async (name) => {
  const f = path.join(out, `${String(++step).padStart(2, '0')}-${name}.png`);
  const fullPage = await page.evaluate(() => document.documentElement.scrollHeight <= 8000);
  await page.screenshot({ path: f, fullPage, timeout: 60000 });
  return f;
};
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
for (const { kind, arg } of steps) {
  try {
    if (kind === 'click') { await page.click(arg, { timeout: 20000 }); await page.waitForTimeout(1000); }
    if (kind === 'fill' || kind === 'select') {
      const cut = arg.indexOf('=>');
      if (cut < 1) throw new Error('needs "<css>=><value>"');
      const [css, value] = [arg.slice(0, cut), arg.slice(cut + 2)];
      if (kind === 'fill') await page.fill(css, value, { timeout: 20000 });
      else { await page.selectOption(css, value, { timeout: 20000 }); await page.waitForTimeout(500); }
    }
    if (kind === 'scroll') { await page.locator(arg).first().scrollIntoViewIfNeeded({ timeout: 20000 }); await page.waitForTimeout(500); }
    if (kind === 'expect') await page.locator(arg).filter({ visible: true }).first().waitFor({ timeout: 10000 });
    if (kind === 'expect-text') await page.getByText(arg).filter({ visible: true }).first().waitFor({ timeout: 10000 });
    if (kind === 'expect-gone') await page.waitForFunction((sel) => ![...document.querySelectorAll(sel)].some((e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true })), arg, { timeout: 10000 });
    if (kind === 'expect-write') {
      const [name, text = ''] = arg.split('=>');
      const plain = (b) => String(b || '').replace(/\\?"/g, '');
      const sent = [...writes.map((w) => [w.table || w.function, w.body]), ...outsidePosts.map((o) => [o.host, o.body])].filter(([n]) => n === name);
      if (!sent.some(([, b]) => plain(b).includes(text))) throw new Error(sent.length ? 'sent, but with ' + sent.map(([, b]) => plain(b).slice(0, 160)).join(' | ') : 'nothing was sent there');
    }
    if (kind === 'expect-url' && page.url() !== base + arg) throw new Error('address is ' + page.url().replace(base, ''));
  } catch (e) { throw new Error(`--${kind} "${arg}": ${e.message.split('\n')[0]}`); }
  shots.push(await shot(kind));
}
} catch (e) {
  harnessErrors.push(e.message.split('\n')[0]);
  try { shots.push(await shot('failed')); } catch {}
}
const finalUrl = page.url().replace(base, '');
let storage = {};
try { storage = await page.evaluate(() => ({ ...localStorage })); } catch {}
await browser.close(); server.close();

const report = { route, tab, phone, slow, finalUrl, harnessErrors, consoleErrors, failedLocalRequests: failed, supabaseWrites: writes, outsidePosts, apiCalls, trackEvents, localStorage: storage, screenshots: shots };
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
console.log(`verify-site: ${harnessErrors.length ? 'FAIL' : 'ran'}, ${shots.length} screenshots, ${consoleErrors.length} console errors, ${writes.length} attempted writes -> ${out}`);
for (const e of harnessErrors) console.log('  FAILED: ' + e.slice(0, 200));
for (const e of consoleErrors) console.log('  console: ' + e.slice(0, 200));
for (const w of writes) console.log(`  write: ${w.method} ${w.table || w.function} ${(w.body || '').slice(0, 120)}`);
process.exit(consoleErrors.length || harnessErrors.length ? 1 : 0);
