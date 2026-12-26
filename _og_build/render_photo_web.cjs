// Takes the /photos/web share card (1200x630) from a local copy of the page, without its buttons.
// The live site answers repeat headless visits with a bot check, so serve this repo and pass its address.
// Run: node _og_build/render_photo_web.cjs http://localhost:8123/photos/web card.png [drag x] [drag y]
// Then save it as a JPEG under a new version name: chat apps keep the old picture by address.
const { chromium } = require('playwright');
(async () => {
  const [url, out, dx = '-120', dy = '40'] = process.argv.slice(2);
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1000, height: 525 }, deviceScaleFactor: 2.4 })).newPage();
  await page.goto(url);
  await page.waitForSelector('.t img.on', { timeout: 15000 });
  await page.waitForTimeout(2500);
  await page.mouse.move(500, 262);
  await page.mouse.down();
  await page.mouse.move(500 + dx / 2, 262 + dy / 2, { steps: 8 });
  await page.mouse.move(500 + +dx, 262 + +dy, { steps: 8 });
  await page.waitForTimeout(200);                               // no throw: the card stops where the drag stops
  await page.mouse.up();
  await page.addStyleTag({ content: 'body>*:not(#glass):not(#stage):not(.card-name){display:none!important}.t>:not(i):not(img):not(:has(img)){display:none!important}' +
    '.card-name{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);background:#fff;border-radius:99px;padding:20px 38px 21px;font:38px/1 "Share Tech Mono",monospace;color:#111;white-space:nowrap;box-shadow:0 0 0 .5px #0000001a,0 10px 34px #0000004d}' });
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div class="card-name">stuart singleton</div>'));
  await page.waitForTimeout(3500);
  await page.screenshot({ path: out });
  await browser.close();
})();
