// Pages for /conversations that depend on the release schedule (middleware.js sends them here):
//   ?view=home               conversations/index.html with each card marked open or locked
//   ?view=post&slug=x        the stored page if it's open, otherwise the locked page with the email form
//   ?view=confirm|unsubscribe  links from the mailing list emails
// Styles come from conversations/index.html, so a redesign there carries over.
import { SITE, LIST_FN, TOPICS, getSchedule, getStoredPage, repoFile, longDate, shortDate, hasDate, esc } from './_lib/conversations.mjs';

const html = (body, status = 200, extra = {}) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', ...extra } });
const NOINDEX = { 'X-Robots-Tag': 'noindex, nofollow' };
const opens = (p) => (hasDate(p) ? `Opens ${shortDate(p.release_at)}` : 'Date to come');

const CSS = `
.card.locked h3{color:var(--muted)}
.card.locked h3 a:hover{color:var(--oxblood)}
.card.locked .meta b{color:var(--oxblood)}
.signup{padding-block:48px;border-bottom:1px solid var(--rule);display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:32px;align-items:end}
.signup h2{margin:0;font-family:var(--serif);font-weight:400;color:var(--oxblood);font-size:clamp(34px,4vw,52px);line-height:1;letter-spacing:-.015em;text-wrap:balance}
.signup p{margin:14px 0 0;font-size:15px;line-height:1.45;max-width:34rem}
.cform .line{display:flex;gap:8px}
.cform input[type=email]{flex:1;min-width:0;font:inherit;font-size:16px;color:var(--ink);background:transparent;border:1px solid var(--ink);border-radius:0;padding:11px 12px}
.cform input[type=email]::placeholder{color:var(--muted)}
.cform input:focus-visible{outline:2px solid var(--oxblood);outline-offset:2px}
.cform button,.btn{font:inherit;font-size:15px;font-weight:600;background:var(--ink);color:var(--paper);border:1px solid var(--ink);padding:11px 18px;cursor:pointer;white-space:nowrap}
.cform button:disabled{opacity:.6;cursor:default}
.cform label.also{display:flex;gap:8px;align-items:baseline;font-size:14px;margin-top:12px}
.cform .hp{position:absolute;left:-9999px}
.cform .msg{font-size:14px;margin:12px 0 0;min-height:1.4em}
.lock{padding-block:44px 64px;border-bottom:1px solid var(--ink)}
.lock .meta{margin-bottom:26px;align-items:center}
.lock h1{margin:0;font-family:var(--serif);font-weight:400;color:var(--oxblood);font-size:clamp(46px,7.4vw,104px);line-height:.92;letter-spacing:-.02em;max-width:15ch;text-wrap:balance}
.lock .dek{font-size:clamp(19px,1.8vw,22px);line-height:1.35;letter-spacing:-.02em;font-weight:500;max-width:36rem;margin:28px 0 0}
.lock .when{font-size:17px;font-weight:700;margin:36px 0 12px}
.lock .cform{max-width:32rem}
.note{font-size:13px;color:var(--muted);margin:12px 0 0}
.askai{padding-block:28px;border-bottom:1px solid var(--rule);font-size:15px;line-height:1.5}
.askai p{margin:0;max-width:44rem}
.askai code{font-size:14px;overflow-wrap:anywhere}
@media (max-width:640px){.signup{grid-template-columns:1fr;gap:22px}.cform .line{flex-wrap:wrap}.cform button{width:100%}}
`;

const form = (slug) => `<form class="cform" data-slug="${esc(slug || '')}">
  <div class="line"><input type="email" name="email" required placeholder="you@email.com" autocomplete="email" aria-label="Your email"><button type="submit">Email me</button></div>
  ${slug ? '<label class="also"><input type="checkbox" name="all"> Send me every new conversation, not only this one</label>' : ''}
  <input class="hp" type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
  <p class="msg" role="status"></p>
</form>`;

const FORM_JS = `<script>
document.querySelectorAll('.cform').forEach(function(f){f.addEventListener('submit',function(e){
  e.preventDefault();var b=f.querySelector('button'),m=f.querySelector('.msg'),all=!f.dataset.slug||(f.elements.all&&f.elements.all.checked);
  b.disabled=true;m.textContent='';
  fetch('${LIST_FN}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'subscribe',email:f.elements.email.value,slug:f.dataset.slug||null,all:all,website:f.elements.website.value})})
  .then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
  .then(function(x){b.disabled=false;
    if(!x.ok){m.textContent=x.j.error||'That didn\\'t work. Try again.';return}
    f.reset();m.textContent='Check your email and tap the link to confirm. If you already confirmed once, you\\'re set.';
    try{gtag('event','conversation_subscribe',{item:f.dataset.slug||'all'})}catch(_){}
  }).catch(function(){b.disabled=false;m.textContent='That didn\\'t work. Check your connection and try again.'})
})});
</script>`;

async function shell(title, main, { script = '' } = {}) {
  const src = (await repoFile('conversations', 'index.html')) || '';
  const style = (/<style>([\s\S]*?)<\/style>/.exec(src) || [])[1] || '';
  const nav = ((/<nav class="top"[\s\S]*?<\/nav>/.exec(src) || [])[0] || '').replace('href="#" aria-current="page"', 'href="/conversations"');
  const foot = (/<footer>[\s\S]*?<\/footer>/.exec(src) || [])[0] || '';
  const og = `${SITE}/conversations/img/og-conversations.png?v=2`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<script async src="https://www.googletagmanager.com/gtag/js?id=G-Y7P9FGW6PT"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag("js",new Date());gtag("config","G-Y7P9FGW6PT");</script><script defer src="/_vercel/insights/script.js"></script>
<title>${esc(title)}</title><meta name="robots" content="noindex">
<meta property="og:title" content="${esc(title)}"><meta property="og:image" content="${og}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${og}">
<style>${style}${CSS}</style></head><body><div class="wrap">
${nav}
${main}
${foot}
</div>${script}</body></html>`;
}

function card(p, date) {
  const no = p.no ? `No. ${String(p.no).padStart(2, '0')}` : '';
  const mins = p.read_min ? `<b>${p.read_min} min</b>` : '';
  return `<article class="card${p.open ? '' : ' locked'}" data-t="${p.topic}">
      <div class="top"><span class="pill">${TOPICS[p.topic]}</span><span>${no}</span></div>
      <h3><a href="/conversations/${p.slug}">${esc(p.title)}</a></h3>
      <p>${esc(p.teaser)}</p>
      <div class="meta">${p.open ? `${mins}<span>${date}</span>` : `<b>${date}</b><a href="/conversations/${p.slug}">Email me when it opens</a>`}</div>
    </article>`;
}

async function home(s) {
  let page = await repoFile('conversations', 'index.html');
  if (!page) return html('Not found', 404);
  const rows = new Map(s.posts.map((p) => [p.slug, p]));
  const grid = /(<div class="grid" id="grid">)([\s\S]*?)(\n\s*<\/div>\s*<\/section>)/.exec(page);
  if (grid) {
    // Hand-written cards stay as written while a post is open. Locked and stored posts get a built card.
    const written = [...grid[2].matchAll(/<article class="card[\s\S]*?<\/article>/g)].map((m) => {
      const slug = (/href="\/conversations\/([a-z0-9-]+)"/.exec(m[0]) || [])[1];
      return { slug, row: rows.get(slug), html: m[0] };
    });
    const have = new Set(written.map((c) => c.slug));
    const open = [
      ...s.posts.filter((p) => p.open && !have.has(p.slug)).map((p) => ({ row: p, html: card(p, shortDate(p.release_at)) })),
      ...written.filter((c) => !c.row || c.row.open).map((c) => (c.row
        ? { ...c, html: c.html.replace(/(<div class="meta"><b>[^<]*<\/b><span>)([^<]*)(<\/span>)/, (_, a, d, z) => a + (new Date(d) > new Date(c.row.release_at) ? d : shortDate(c.row.release_at)) + z) } : c)),
    ].sort((a, b) => new Date(b.row?.release_at || 0) - new Date(a.row?.release_at || 0));
    const locked = s.posts.filter((p) => !p.open)
      .sort((a, b) => (hasDate(a) ? new Date(a.release_at).getTime() : Infinity) - (hasDate(b) ? new Date(b.release_at).getTime() : Infinity) || 0);
    const cards = [...open.map((c) => c.html), ...locked.map((p) => card(p, opens(p)))];
    page = page.replace(grid[0], () => `${grid[1]}\n    ${cards.join('\n    ')}${grid[3]}`);
    page = page.replace('<h2>Latest</h2>', locked.length ? '<h2>Latest and coming up</h2>' : '<h2>Latest</h2>');

    const count = {};
    for (const c of open) { const t = c.row?.topic || (/data-t="(\w+)"/.exec(c.html) || [])[1]; count[t] = (count[t] || 0) + 1; }
    for (const [id, t] of [['music-business', 'music'], ['photography', 'photo'], ['making-things', 'make']]) {
      const n = count[t] || 0;
      page = page.replace(new RegExp(`(<li id="${id}">[\\s\\S]*?<small>)[^<]*(</small>)`), `$1${n ? `${n} post${n === 1 ? '' : 's'}` : 'Coming up'}$2`);
    }
  }
  // The email sign-up shows only while a post is listed as coming up.
  const signup = s.posts.some((p) => !p.open) ? `<section class="signup" id="email" aria-label="Get new conversations by email">
  <div><h2>Get the next one when it opens</h2><p>One email when a new conversation is out. Unsubscribe any time.</p></div>
  ${form('')}
</section>
` : '';
  const extra = `${signup}<section class="askai" aria-label="Use with Claude"><p><b>Ask Claude about any of this.</b> In Claude, open Settings, then Connectors, choose Add custom connector and paste <code>${SITE}/mcp/conversations</code>. Claude can then search every open conversation and link you to the source.</p></section>
`;
  page = page.replace('<section class="topics"', () => `${extra}\n<section class="topics"`)
    .replace('</style>', () => `${CSS}</style>`)
    .replace('</body>', () => `${FORM_JS}</body>`);
  if (s.preview) page = page.replace('<header class="mast">', '<p class="note">Preview is on in this browser, so locked posts open for you. <a href="/conversations?preview=off">Turn it off</a></p>\n<header class="mast">');
  return html(page);
}

// A stored post going public: drop the draft's notes to Stuart and its noindex tag, and count visits like the posts in the repo.
const publicPage = (stored) => {
  const page = stored.replace(/[ \t]*<!--\s*(?:Stuart:|DRAFT:)[\s\S]*?-->\n?/g, '')
    .replace(/<meta name="robots" content="noindex[^>]*>\n?/g, '');
  return page.includes('/conversations/visits.js') ? page
    : page.replace('</body>', () => '<script src="/conversations/visits.js" defer></script>\n</body>');
};

async function lockedPage(p) {
  const main = `<main class="lock">
  <div class="meta"><span class="pill">${TOPICS[p.topic]}</span>${p.no ? `<span>No. ${String(p.no).padStart(2, '0')}</span>` : ''}${p.read_min ? `<span>${p.read_min} min read</span>` : ''}</div>
  <h1>${esc(p.title)}</h1>
  <p class="dek">${esc(p.teaser)}</p>
  <p class="when">${hasDate(p) ? `Opens ${longDate(p.release_at)}` : 'Coming up, date to come'}</p>
  ${form(p.slug)}
  <p class="note">You'll get one email the morning it opens. <a href="/conversations">See what's open now</a></p>
</main>`;
  return html(await shell(`${p.title} | Conversations`, main, { script: FORM_JS }), 200, NOINDEX);
}

async function listPage(view, token) {
  const un = view === 'unsubscribe';
  const ok = /^[0-9a-f-]{36}$/i.test(token || '');
  const main = `<main class="lock"><h1>${un ? 'Stop these emails?' : 'Confirm your email'}</h1>
  <p class="dek">${ok ? (un ? 'You won\'t get any more emails about new conversations.' : 'One tap and you\'re on the list.') : 'This link is incomplete. Open it again from the email.'}</p>
  ${ok ? `<p style="margin:28px 0 0"><button class="btn" id="go" type="button">${un ? 'Unsubscribe' : 'Confirm'}</button></p>` : ''}
  <p class="note" id="out" role="status"></p><p class="note"><a href="/conversations">Back to Conversations</a></p></main>`;
  const script = ok ? `<script>document.getElementById('go').addEventListener('click',function(){var b=this,o=document.getElementById('out');b.disabled=true;
fetch('${LIST_FN}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'${view}',token:'${token}'})}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error);b.hidden=true;o.textContent='${un ? 'Done. You\\\'re unsubscribed.' : 'You\\\'re on the list. The next one comes to your inbox when it opens.'}'})}).catch(function(e){b.disabled=false;o.textContent=e.message||'That didn\\'t work. Try again.'})});</script>` : '';
  return html(await shell(un ? 'Unsubscribe | Conversations' : 'Confirm | Conversations', main, { script }), 200, { ...NOINDEX, 'Referrer-Policy': 'no-referrer' });
}

export async function GET(req) {
  const url = new URL(req.url, SITE);
  const view = url.searchParams.get('view') || 'home';
  if (view === 'confirm' || view === 'unsubscribe') return listPage(view, url.searchParams.get('t'));
  const key = (/(?:^|;\s*)ss_conv_preview=([0-9a-f]{32,128})/.exec(req.headers.get('cookie') || '') || [])[1];
  try {
    const s = await getSchedule(key);
    if (view === 'home') return await home(s);
    const post = s.posts.find((p) => p.slug === url.searchParams.get('slug'));
    if (!post) return html(await shell('Not found | Conversations', '<main class="lock"><h1>Nothing here</h1><p class="dek"><a href="/conversations">Back to Conversations</a></p></main>'), 404, NOINDEX);
    if (post.stored && (post.open || s.preview)) {
      const page = await getStoredPage(post.slug, key);
      if (page) return post.open ? html(publicPage(page)) : html(page, 200, NOINDEX);
    }
    return await lockedPage(post);
  } catch (e) {
    console.error('conversations', String(e));
    const plain = view === 'home' && await repoFile('conversations', 'index.html');
    if (plain) return html(plain); // no schedule: the hub still loads, and middleware keeps locked posts shut
    return html('This page can\'t load right now. Please try again in a few minutes.', 503, { 'Retry-After': '120' });
  }
}

export async function HEAD(req) {
  const r = await GET(req);
  return new Response(null, { status: r.status, headers: r.headers });
}
