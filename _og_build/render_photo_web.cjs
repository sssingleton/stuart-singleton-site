// Records the /photos/web share card (1200x630) from a local copy of the page: a still and a silent looping MP4 of the
// columns rolling in. The live site answers repeat headless visits with a bot check, so serve this repo and pass its address.
// Run: node _og_build/render_photo_web.cjs http://localhost:8123/labs/photo-web/index.html og-photo-web-v3
// Use a new version name for new art: chat apps keep the old picture by address.
// Optional 4th and 5th arguments shift which photo sits in the middle, in columns and rows; "still" as 6th skips the video.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const FPS = 30;
(async () => {
  const [url, out, right = '0', down = '0', only] = process.argv.slice(2);
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1000, height: 525 }, deviceScaleFactor: 1.2 })).newPage();
  await page.route('**/api/track', r => r.fulfill({ status: 204 }));
  await page.route('**/web.json', async r => {
    const web = await (await r.fetch()).json(), col = web.start % web.cols, row = Math.floor(web.start / web.cols);
    web.start = ((row + +down + web.rows) % web.rows) * web.cols + (col + +right + web.cols) % web.cols;
    await r.fulfill({ json: web });
  });
  await page.addInitScript(() => { Animation.prototype.play = () => {}; });   // the photos wait: each frame below sets their time
  await page.goto(url);
  await page.addStyleTag({ content: 'body>*:not(#glass):not(#stage):not(.card-name),.t b{display:none!important}' +
    '.card-name{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);background:#fff;border-radius:99px;padding:20px 38px 21px;font:38px/1 "Share Tech Mono",monospace;color:#111;white-space:nowrap;box-shadow:0 0 0 .5px #0000001a,0 10px 34px #0000004d}' });
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div class="card-name">stuart singleton</div>'));
  await page.waitForFunction(() => { const all = [...document.querySelectorAll('.t')]; return all.length && all.every(t => t.querySelector('img.on')); }, null, { timeout: 30000 });
  await page.waitForTimeout(2500);
  const length = await page.evaluate(() => {
    window.moves = document.getAnimations().filter(a => !(a instanceof CSSTransition));
    window.seek = ms => moves.forEach(a => { a.currentTime = Math.min(ms, a.effect.getComputedTiming().endTime - .01); });
    return Math.max(...moves.map(a => a.effect.getComputedTiming().endTime));
  });
  const shot = async (ms, options) => { await page.evaluate(ms => seek(ms), ms); return page.screenshot(options); };
  await shot(length, { path: out + '.png' });
  if (only !== 'still') {
    // starts and ends on the finished wall, because most apps show only the first frame
    const times = [], push = (seconds, at) => { const n = Math.round(seconds * FPS); for (let k = 0; k < n; k++) times.push(at(k / n)); };
    push(1.3, () => length); push(.9, k => length * .75 * (1 - k * k * (3 - 2 * k))); push(length / 1000, k => length * k); push(.5, () => length);
    const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '23', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', '-an', out + '.mp4'], { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = once(ff, 'close'); let last, frame;
    for (const t of times) { if (t !== last) { frame = await shot(t, { type: 'jpeg', quality: 95 }); last = t; } if (!ff.stdin.write(frame)) await once(ff.stdin, 'drain'); }
    ff.stdin.end(); if ((await done)[0] !== 0) throw new Error('ffmpeg failed');
    console.log((times.length / FPS).toFixed(1) + ' s');
  }
  await browser.close();
})();
