// Renders an animated share preview: node tools/og-motion/render.mjs <version> [post slug]
// No slug = the /conversations page (conversations.html); with a slug = that post's scene (posts.html).
// music or beats as the slug = the /music and /music/beats pages (music.html), written as music/og/<slug>-<version>.jpg and .mp4.
// guides/<guide slug>, or guides/index for the /guides page = that scene in guides.html, written as guides/og/<slug>-<version>.jpg and .mp4.
// Everything else writes conversations/img/og-<conversations or slug>-<version>.png (still = first frame) and .mp4. Needs playwright and ffmpeg.
// Chat apps cache previews by address, so use a new version each time the art changes, then update the og tags.
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), FPS = 30;
const [version, name = ''] = process.argv.slice(2), GUIDE = name.startsWith('guides/'), slug = GUIDE ? name.slice(7) : name;
if (!/^[a-z0-9]+$/.test(version || '') || !/^[a-z0-9-]*$/.test(slug) || (GUIDE && !slug)) { console.error('Usage: node tools/og-motion/render.mjs <version, e.g. m1> [post slug, music, beats or guides/<slug>]'); process.exit(1); }
const MUSIC = !GUIDE && (slug === 'music' || slug === 'beats');
const TYPE = { '.html': 'text/html', '.js': 'text/javascript', '.woff2': 'font/woff2', '.webp': 'image/webp', '.jpg': 'image/jpeg' };
const server = createServer(async (q, r) => {
  const f = path.join(ROOT, path.normalize(new URL(q.url, 'http://x').pathname));
  try { const b = await readFile(f); r.writeHead(200, { 'Content-Type': TYPE[path.extname(f)] || 'application/octet-stream' }); r.end(b); } catch { r.writeHead(404); r.end(); }
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/tools/og-motion/${GUIDE ? `guides.html?guide=${slug}` : MUSIC ? `music.html?scene=${slug}` : slug ? `posts.html?post=${slug}` : 'conversations.html'}`);
  if (slug && !MUSIC && !await page.evaluate(s => (window.guides || window.posts).includes(s), slug)) throw new Error(`No scene for ${slug} in ${GUIDE ? 'guides' : 'posts'}.html`);
  await page.evaluate(() => window.ready);
  const total = Math.round(await page.evaluate(() => window.seconds) * FPS);
  const shot = (t, type = 'image/png') => page.evaluate(([t, type]) => { window.frame(t); return document.getElementById('c').toDataURL(type, .92).split(',')[1]; }, [t, type]).then(s => Buffer.from(s, 'base64'));
  const out = path.join(ROOT, GUIDE ? `guides/og/${slug}-${version}` : MUSIC ? `music/og/${slug}-${version}` : `conversations/img/og-${slug || 'conversations'}-${version}`), JPG = GUIDE || MUSIC, still = JPG ? '.jpg' : '.png';
  await writeFile(out + still, await shot(0, JPG ? 'image/jpeg' : 'image/png'));
  const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'png', '-framerate', String(FPS), '-i', '-', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', slug === 'beats' ? '27' : '20', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', '-an', out + '.mp4'], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = once(ff, 'close');
  for (let i = 0; i < total; i++) if (!ff.stdin.write(await shot(i / FPS))) await once(ff.stdin, 'drain');
  ff.stdin.end();
  if ((await done)[0] !== 0) throw new Error('ffmpeg failed');
  console.log(`${total} frames, ${(total / FPS).toFixed(1)} s -> ${path.relative(ROOT, out)}${still} and .mp4`);
} finally { await browser.close(); server.close(); }
