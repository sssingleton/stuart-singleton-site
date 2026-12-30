// /api/gallery: the live gallery, read from the database at most about once a minute and
// shared by everyone through Vercel's cache. Before this every page view read the whole
// photo library itself, and a few at once stalled the database (Dec 25 and 26, 2026).
// If the database doesn't answer, the page keeps the copy it already drew (/gallery.json).
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { buildGallery } from './_lib/gallery.mjs';

const SUPA_URL = 'https://zbcdeglxwrappriwpxwt.supabase.co';
// The same public key already shipped in index.html.
const SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpiY2RlZ2x4d3JhcHByaXdweHd0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM5MzcyODUsImV4cCI6MjA4OTUxMzI4NX0.IMGxd2IIRvVWgA441aLFtH2VujrZgVRehv2Hb2qNEus';

async function getJson(pathAndQuery, label) {
  const r = await fetch(`${SUPA_URL}/rest/v1/${pathAndQuery}`, {
    headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`${label} ${r.status}`);
  return r.json();
}

// One read at a time per instance, and a short rest after a failure, so visitors don't
// pile onto a database that is struggling.
let pending = null, restUntil = 0;
function readGallery() {
  if (Date.now() < restUntil) return Promise.reject(new Error('resting after a failed read'));
  pending ||= readFile(path.join(process.cwd(), 'index.html'), 'utf8')
    .then((indexHtml) => buildGallery(getJson, indexHtml))
    .catch((e) => { restUntil = Date.now() + 15000; throw e; })
    .finally(() => { pending = null; });
  return pending;
}

export async function GET() {
  try {
    return Response.json(await readGallery(), { headers: {
      'Cache-Control': 'public, max-age=0, must-revalidate',
      // Fresh for 1 minute, then served while one request refreshes it, for up to 4 more.
      'Vercel-CDN-Cache-Control': 'public, s-maxage=60, stale-while-revalidate=240, stale-if-error=3600',
    } });
  } catch (e) {
    console.error('gallery:', e.message);
    return Response.json({ error: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
