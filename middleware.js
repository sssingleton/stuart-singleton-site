// Locks unreleased Conversations. Runs before Vercel serves the static files, so a post's file
// can sit in conversations/<slug>/ and still not open until its date.
//   open post in the repo      -> served as the normal static page
//   locked post, or a post whose text is stored in Supabase -> /api/conversations
//   anything not in the schedule -> 404 (glossary, fonts, images and terms.js are always served)
// ?preview=<key> lets Stuart read locked posts on that browser; ?preview=off ends it.
const SUPA_URL = 'https://zbcdeglxwrappriwpxwt.supabase.co';
const SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpiY2RlZ2x4d3JhcHByaXdweHd0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM5MzcyODUsImV4cCI6MjA4OTUxMzI4NX0.IMGxd2IIRvVWgA441aLFtH2VujrZgVRehv2Hb2qNEus';

export const config = { matcher: ['/conversations', '/conversations/:path*'] };

const next = () => new Response(null, { headers: { 'x-middleware-next': '1' } });
const rewrite = (url) => new Response(null, { headers: { 'x-middleware-rewrite': url.toString() } });
// drafts = Stuart's sign-in page (conversations-admin.html); the page itself holds no draft text.
const PASS = new Set(['fonts', 'img', 'glossary', 'terms.js', 'visits.js', 'drafts']);
// Still readable if the schedule can't be reached. Only posts that are already out.
const ALWAYS_OPEN = new Set(['1000-true-fans', 'where-your-spotify-money-goes', 'analog-vs-digital-recording',
  'why-film-looks-different', 'film-vs-digital', 'sunbalance', 'independent-artist', 'cover-songs']);
let cached = null; // { at, data }: public schedule only, never a preview one

async function schedule(key) {
  if (!key && cached && Date.now() - cached.at < 30000) return cached.data;
  for (let i = 0; i < 2; i++) { // one retry: a cold start can drop the first call
    try {
      const r = await fetch(`${SUPA_URL}/rest/v1/rpc/conversations_schedule`, {
        method: 'POST', signal: AbortSignal.timeout(3000),
        headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_key: key || null }),
      });
      if (!r.ok) throw new Error(String(r.status));
      const data = await r.json();
      if (!key) cached = { at: Date.now(), data };
      return data;
    } catch (e) { console.error('conversations schedule', String(e)); }
  }
  return cached ? cached.data : null;
}

export default async function middleware(req) {
  const url = new URL(req.url);
  let parts;
  try { parts = decodeURIComponent(url.pathname).split('/').filter(Boolean).slice(1); } catch { return new Response('Bad request', { status: 400 }); }
  if (parts.some((p) => p === '..' || p === '.')) return new Response('Bad request', { status: 400 });
  const slug = parts[0] === 'index.html' ? '' : (parts[0] || '');
  if (PASS.has(slug)) return next();

  const pv = url.searchParams.get('preview');
  if (pv !== null) {
    const ok = /^[0-9a-f]{32,128}$/.test(pv);
    url.searchParams.delete('preview');
    return new Response(null, { status: 302, headers: {
      Location: url.pathname + url.search, 'Cache-Control': 'no-store',
      'Set-Cookie': `ss_conv_preview=${ok ? pv : ''}; Path=/; Max-Age=${ok ? 31536000 : 0}; HttpOnly; SameSite=Lax; Secure`,
    } });
  }

  const api = new URL('/api/conversations', url);
  if (!slug) { api.searchParams.set('view', 'home'); return rewrite(api); }
  if (slug === 'confirm' || slug === 'unsubscribe') {
    api.searchParams.set('view', slug);
    api.searchParams.set('t', url.searchParams.get('t') || '');
    return rewrite(api);
  }

  const m = /(?:^|;\s*)ss_conv_preview=([0-9a-f]{32,128})/.exec(req.headers.get('cookie') || '');
  const s = await schedule(m && m[1]);
  if (!s) {
    if (ALWAYS_OPEN.has(slug)) return next();
    return new Response('This page can\'t load right now. Please try again in a few minutes.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '120', 'Cache-Control': 'no-store' } });
  }
  const post = s.posts.find((p) => p.slug === slug);
  // A slug the schedule doesn't list gets a 404 there, so a file deployed before its row stays shut.
  if (post && (post.open || (s.preview && post.approved)) && !post.stored) return next();
  api.searchParams.set('view', 'post');
  api.searchParams.set('slug', slug);
  return rewrite(api);
}
