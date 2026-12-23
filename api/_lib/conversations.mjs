// Shared by /api/conversations (pages) and /api/conversations-mcp (search index).
// The schedule and the text of posts that aren't in this public repo live in Supabase
// (public.conversations). The database decides what is open: approved + release_at in the past.
// The anon key below is the same public one already shipped in index.html.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const SUPA_URL = 'https://zbcdeglxwrappriwpxwt.supabase.co';
const SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpiY2RlZ2x4d3JhcHByaXdweHd0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM5MzcyODUsImV4cCI6MjA4OTUxMzI4NX0.IMGxd2IIRvVWgA441aLFtH2VujrZgVRehv2Hb2qNEus';
export const SITE = 'https://stuartsingleton.com';
export const LIST_FN = `${SUPA_URL}/functions/v1/conversation-list`;
export const TOPICS = { music: 'Music business', photo: 'Photography', make: 'Making things' };

export async function rpc(name, args, ms = 4000) {
  const r = await fetch(`${SUPA_URL}/rest/v1/rpc/${name}`, {
    method: 'POST', signal: AbortSignal.timeout(ms),
    headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args || {}),
  });
  if (!r.ok) throw new Error(`${name} ${r.status}`);
  return r.json();
}
export const getSchedule = (key) => {
  const get = () => rpc('conversations_schedule', { p_key: key || null });
  return get().catch(get); // one retry: a cold start can drop the first call
};
export const getStoredPage = (slug, key) => rpc('conversation_page', { p_slug: slug, p_key: key || null });

export async function repoFile(...parts) {
  try { return await readFile(path.join(process.cwd(), ...parts), 'utf8'); } catch { return null; }
}

const CT = 'America/Chicago';
export const longDate = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: CT, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
export const shortDate = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: CT, month: 'short', day: 'numeric', year: 'numeric' });
// A date that has passed without the post being approved reads as "soon", never as a missed date.
export const hasDate = (p) => !!p.release_at && new Date(p.release_at) > new Date();
export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
