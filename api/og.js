// /api/og — share card for a photo or print set opened inside the gallery.
// The gallery's "Copy link" and Back-button history use /photos?photo=<id> and
// /photos?set=<slug>. Those are app routes, so link unfurlers (iMessage, Facebook,
// Slack...) used to get the generic gallery card instead of the photo that was shared.
// vercel.json routes only unfurler user agents here; people still get the app.
export const config = { runtime: 'edge' };

const SUPA_URL = 'https://zbcdeglxwrappriwpxwt.supabase.co';
// Public anon key (same one index.html ships); reads only rows RLS already makes public.
const SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpiY2RlZ2x4d3JhcHByaXdweHd0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM5MzcyODUsImV4cCI6MjA4OTUxMzI4NX0.IMGxd2IIRvVWgA441aLFtH2VujrZgVRehv2Hb2qNEus';
const SITE = 'https://stuartsingleton.com';

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const titleCase = t => String(t).replace(/\b([a-z])/g, (m, c) => c.toUpperCase());

function ogImage(src) {
  const marker = '/storage/v1/object/public/';
  const i = String(src || '').indexOf(marker);
  if (i === -1) return src || null;
  return src.slice(0, i) + '/storage/v1/render/image/public/' + src.slice(i + marker.length).split('?')[0] +
    '?width=1200&quality=80&resize=contain';
}

async function rest(path) {
  const r = await fetch(SUPA_URL + '/rest/v1/' + path, { headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + SUPA_KEY } });
  if (!r.ok) return [];
  return r.json();
}

async function photo(id) {
  const rows = await rest('photos?select=id,title,description,src&hidden=eq.false&id=eq.' + id);
  return rows[0] || null;
}

function page({ title, desc, image, alt, url }) {
  const img = image || SITE + '/og-gallery.jpg';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} | Stuart Singleton</title>
<link rel="canonical" href="${esc(url)}">
<meta name="description" content="${esc(desc)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Stuart Singleton">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(img)}">
<meta property="og:image:alt" content="${esc(alt || title)}">
<meta property="og:url" content="${esc(url)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(img)}">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
</head>
<body><p><a href="${esc(url)}">${esc(title)}</a></p></body>
</html>`;
}

export default async function handler(req) {
  const q = new URL(req.url).searchParams;
  const id = (q.get('photo') || '').replace(/\D/g, '');
  const slug = (q.get('set') || '').replace(/[^a-z0-9-]/gi, '');
  let card = null;
  try {
    if (id) {
      const p = await photo(id);
      if (p) {
        const t = p.title ? titleCase(p.title) : 'Photo';
        card = {
          title: t + ' — Stuart Singleton',
          desc: p.description ? String(p.description).replace(/\.?\s*$/, '.') + ' Photo by Stuart Singleton.' : 'A photo from the Stuart Singleton gallery. Order it as a fine art print.',
          image: ogImage(p.src), alt: p.description || t,
          url: SITE + '/photos?photo=' + p.id,
        };
      }
    } else if (slug) {
      const s = (await rest('print_sets?select=name,slug,photo_ids,cover_photo_id&active=eq.true&slug=eq.' + slug))[0];
      if (s) {
        const ids = Array.isArray(s.photo_ids) ? s.photo_ids : [];
        const cover = await photo(String(s.cover_photo_id || ids[0] || '').replace(/\D/g, '') || '0');
        card = {
          title: s.name + ' — Stuart Singleton',
          desc: ids.length + ' photos from the Stuart Singleton gallery. Browse the set and order any frame as a fine art print.',
          image: cover && ogImage(cover.src), alt: s.name,
          url: SITE + '/photos?set=' + s.slug,
        };
      }
    }
  } catch (e) {}
  if (!card) card = {
    title: 'Photography Gallery — Stuart Singleton',
    desc: 'Nashville, Brentwood, Europe, and the road between. Browse the archive and order any frame as a fine art print.',
    image: SITE + '/og-gallery.jpg', alt: 'Stuart Singleton — Photography', url: SITE + '/photos',
  };
  return new Response(page(card), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400' } });
}
