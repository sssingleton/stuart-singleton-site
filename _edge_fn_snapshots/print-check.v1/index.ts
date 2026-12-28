// print-check v1 (2026-12-28): compares the picture on the site with the file that prints, for the photos it is given.
// Called by the database (print_check_ask) whenever either file changes. Plain code, no AI, no repeating job.
// It reads two small copies, saves one line per pair with print_check_save(), and the database decides about the sale.
// It never changes a photo or a print file. Emails Stuart when a photo that should be for sale is held.
//
// Auth: header x-job-token = app_job_tokens.token where name = 'print-check'. verify_jwt: false.
// Body: { ids: [photo id, up to 10], quiet?: true }   quiet = no emails (first fill)
// Database half: _sql/2026-12-28-print-check.sql
import { createClient } from 'npm:@supabase/supabase-js@2';
import jpeg from 'npm:jpeg-js@0.4.4';
import { compare, exif, type Picture } from './compare.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const OWNER_EMAIL = 'stuartssingleton@gmail.com';
const HEAD = 262144; // enough of a JPEG for its EXIF block

type Pair = { asset_id: number; variant: string; bucket: string; path: string; src: string; src_bucket: string; src_path: string; files: string | null; same_file: boolean };

const open = (b: Uint8Array): Picture => jpeg.decode(b, { useTArray: true, maxMemoryUsageInMB: 128 });

async function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
  let r = await fetch(url, { headers, signal: AbortSignal.timeout(25000) });
  if (r.status >= 500 || r.status === 429) { await r.body?.cancel(); await new Promise((ok) => setTimeout(ok, 1500)); r = await fetch(url, { headers, signal: AbortSignal.timeout(25000) }); }
  return r;
}
async function link(bucket: string, path: string, small: boolean): Promise<string> {
  const { data, error } = await admin.storage.from(bucket).createSignedUrl(path, 300, small ? { transform: { width: 240, quality: 80, resize: 'contain' } } : undefined);
  if (error || !data?.signedUrl) throw new Error('no link to ' + bucket + '/' + path);
  return data.signedUrl;
}

// A small copy. Files over about 50 MB can't be shrunk by the storage server, so use the preview inside the file.
async function small(bucket: string, path: string, inside: Uint8Array | null): Promise<Picture> {
  const r = await get(await link(bucket, path, true), { Accept: 'image/jpeg' });
  if (r.ok) return open(new Uint8Array(await r.arrayBuffer()));
  await r.body?.cancel();
  if (inside) return open(inside);
  throw new Error('no small copy of ' + bucket + '/' + path + ' (' + r.status + ')');
}

async function head(bucket: string, path: string): Promise<Uint8Array> {
  const r = await get(await link(bucket, path, false), { Range: 'bytes=0-' + (HEAD - 1) });
  if (!r.ok || !r.body) throw new Error('could not read ' + bucket + '/' + path + ' (' + r.status + ')');
  const out = new Uint8Array(HEAD); let n = 0;
  const rd = r.body.getReader();
  while (n < HEAD) { const { done, value } = await rd.read(); if (done) break; const c = value.subarray(0, HEAD - n); out.set(c, n); n += c.length; }
  await rd.cancel().catch(() => {});
  return out.subarray(0, n);
}

async function check(p: Pair): Promise<{ result: string; numbers: Record<string, unknown> }> {
  try {
    const about = exif(await head(p.bucket, p.path));
    const [site, print] = await Promise.all([small(p.src_bucket, p.src_path, null), small(p.bucket, p.path, about.thumb)]);
    const c = compare(site, print, p.variant);
    // Turned only by a note inside the file: the small copy obeys the note, the lab may not.
    if (about.orientation !== 1) return { result: 'sideways', numbers: { ...c.numbers, note_in_file: about.orientation } };
    return c;
  } catch (e) { return { result: 'unreadable', numbers: { error: String((e as Error).message || e).slice(0, 200) } }; }
}

const WHY: Record<string, string> = {
  picture: 'The print file shows a different picture.', sideways: 'The print file is turned sideways.', crop: 'The print file is cropped differently.',
  close: 'The print file looks like the same scene, but it may be another frame or a straightened version.',
  color: 'The print file has different color or light.', unreadable: 'The two pictures could not be compared.',
};
async function tell(id: number, title: string | null, why: string) {
  const key = Deno.env.get('RESEND_API_KEY');
  if (!key) return;
  const name = (title || 'Photo ' + id).replace(/[<>&]/g, '');
  await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ from: 'Stuart Singleton <prints@stuartsingleton.com>', to: [OWNER_EMAIL], subject: `Not for sale yet: ${name}`,
      html: `<p><b>${name}</b> (#${id}) is off sale. ${WHY[why]}</p><p>See the two side by side in <a href="https://stuartsingleton.com/mr.manager">/mr.manager</a>, Master Review. If the difference is on purpose, approve it there. If it is the wrong file, add the right one, and the photo goes back on sale by itself.</p>` }),
  }).then(async (r) => { if (!r.ok) console.error('email failed', r.status, (await r.text()).slice(0, 200)); }).catch((e) => console.error('email failed', String(e)));
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const tok = req.headers.get('x-job-token') || '';
  const t = await admin.from('app_job_tokens').select('token').eq('name', 'print-check').maybeSingle();
  if (!tok || !t.data || t.data.token !== tok) return json({ error: 'not allowed' }, 403);
  const body = await req.json().catch(() => ({}));
  const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(Number))].filter((n) => Number.isInteger(n) && (n as number) > 0).slice(0, 10) as number[];
  const out: unknown[] = [];
  // Photos still waiting because an earlier try failed get another one now, so nothing has to run on a clock.
  const { data: late } = await admin.rpc('print_check_waiting');
  for (const id of [...new Set([...ids, ...((late || []) as number[])])]) {
    const [{ data: pairs, error }, { data: known }] = await Promise.all([admin.rpc('print_pairs', { p_photo: id }), admin.from('print_checks').select('asset_id,files').eq('photo_id', id)]);
    if (error) { out.push({ id, error: error.message }); continue; }
    for (const p of (pairs || []) as Pair[]) {
      if (!p.files || p.same_file || (known || []).some((k) => k.asset_id === p.asset_id && k.files === p.files)) continue;
      const c = await check(p);
      const s = await admin.rpc('print_check_save', { p_photo: id, p_asset: p.asset_id, p_files: p.files, p_result: c.result, p_numbers: c.numbers });
      if (s.error) { out.push({ id, error: s.error.message }); continue; }
      out.push({ id, variant: p.variant, ...c });
      if (s.data?.new && s.data.held && c.result !== 'match' && !body.quiet) await tell(id, s.data.title, c.result);
    }
  }
  return json({ done: out });
});
