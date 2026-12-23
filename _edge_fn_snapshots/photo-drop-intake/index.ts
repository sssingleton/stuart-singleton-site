// photo-drop-intake: receives photos from the MacBook Photo Dump watcher and saves them as
// HIDDEN drafts, exactly like a Bulk Upload with "Publish as they finish" unticked.
//
// Auth: header x-drop-token = app_job_tokens.token where name = 'photo-drop'.
// Body: multipart/form-data
//   preview   (file, required)  JPEG, long edge <= 2048, made on the Mac with sips
//   master    (file, optional)  the untouched full-res export (print master), private bucket
//   folder    'web' | 'print'   which Photo Dump folder it came from (logged only; drops are NEVER marked
//             for sale: Stuart 2026-12-13, for sale is set by hand in /mr.manager, not by folder or rating)
//   filename, sha256 (of master if sent, else of preview), w, h (preview), mw, mh (master),
//   camera_model (EXIF model string), taken_at (ISO)
//   match_only '1'  name-matching pass: never creates a photo. If the file matches a site photo
//                   (same bytes or perceptual hash), store its filename/capture time on that photo.
//   master_only '1' attach the master to an EXISTING photo, never create one. Target: attach_to
//                   (photo id) if given, else match_photo_file(filename, taken_at), else perceptual
//                   hash of the preview. Returns { attached: id } or { attached: null, reason }.
// Duplicate rule (Stuart 2026-11-28): before creating a photo, (1) same bytes, (2) same filename + capture
// day, (3) perceptual hash within 5 bits, unless both capture times are known and differ = the same photo: never create one, attach the master to the
// existing photo if it's bigger. A weaker hint (same name, unknown date; or hash within 10 bits) creates
// the photo but logs it 'possible_duplicate', which auto-publish skips and the Drop Inbox flags.
// Returns { id } for a new draft, or { duplicate: <photo id> } if the same file (SHA-256) or a near
// copy (perceptual hash within 5 bits) is already on the site; near copies also say whether that
// photo already has a print master, so Claude can list high-res swaps for Stuart.
//
// After saving it pokes auto-title-photos and smart-tag-photos for the new id, so title,
// description, place and smart tags fill in within a minute or two. Cron publish-titled-drops
// then unhides each drop once it has a title (Stuart, 2026-11-28: drops are finished edits).
// The original filename and capture time are kept on photos (source_filename, captured_at).

import { createClient } from 'npm:@supabase/supabase-js@2';
import { decode } from 'https://deno.land/x/imagescript@1.3.0/mod.ts';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const MASTERS = 'photos-masters';
const MASTER_MIN_EDGE = 2400; // same line the Bulk Upload uses
const NEAR_DUP = 5;           // dHash bits (out of 64) for "same photo"
function hamming(a: string, b: string) {
  let d = 0;
  for (let i = 0; i < 16; i++) { let x = parseInt(a[i], 16) ^ parseInt(b[i], 16); while (x) { d += x & 1; x >>= 1; } }
  return d;
}

function cameraFrom(model: string): string {
  const m = model.toLowerCase();
  if (m.includes('nomo')) return 'nomo';
  if (m.includes('campsnap') || m.includes('camp snap')) return 'campsnap';
  return 'fujifilm-xt5';
}
const bucketFor = (cam: string) => (cam === 'fujifilm-xt5' ? 'photos' : 'photos-' + cam);
const stamp = () => Date.now() + '_' + Math.random().toString(36).slice(2, 6);

// 9x8 difference hash. The admin page makes one too, but shrinks the photo another way, so the two can't
// be compared: this one lives in photos.drop_hash, the admin's in photos.phash.
async function dhash(publicUrl: string): Promise<string | null> {
  try {
    const r = await fetch(publicUrl.replace('/object/public/', '/render/image/public/') + '?width=64&quality=80&resize=contain');
    if (!r.ok) return null;
    const img = await decode(new Uint8Array(await r.arrayBuffer()));
    img.resize(9, 8);
    const px = img.bitmap as Uint8ClampedArray;
    let bits = '';
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const i = (y * 9 + x) * 4, j = i + 4;
      const a = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
      const b = px[j] * 0.299 + px[j + 1] * 0.587 + px[j + 2] * 0.114;
      bits += a > b ? '1' : '0';
    }
    let hex = '';
    for (let k = 0; k < 64; k += 4) hex += parseInt(bits.slice(k, k + 4), 2).toString(16);
    return hex;
  } catch { return null; }
}

// Give photos that have no drop_hash yet (added in /mr.manager, or a failed try) one. Returns how many are left.
async function fillHashes(limit: number) {
  const { data, error } = await admin.from('photos').select('id,src').is('drop_hash', null).not('src', 'is', null).order('id', { ascending: false }).limit(limit);
  if (error) throw new Error('reading photos: ' + error.message);
  const todo = (data || []) as { id: number; src: string }[];
  let filled = 0;
  for (let i = 0; i < todo.length; i += 8) {
    await Promise.all(todo.slice(i, i + 8).map(async (p) => {
      const h = await dhash(p.src);
      if (h && !(await admin.from('photos').update({ drop_hash: h }).eq('id', p.id)).error) filled++;
    }));
  }
  const left = await admin.from('photos').select('id', { count: 'exact', head: true }).is('drop_hash', null);
  return { tried: todo.length, filled, left: left.count };
}

// Two frames of a burst look alike too. When both capture times are known and differ, it isn't the same photo.
const otherMoment = (a: string | null, b: string | null) => !!a && !!b && Math.abs(Date.parse(a) - Date.parse(b)) >= 1000;

// Every drop_hash on the site. One read stops at 1,000 rows, so go a page at a time.
async function siteHashes() {
  const { left } = await fillHashes(80);
  if ((left || 0) > 25) throw new Error(left + ' site photos have no fingerprint yet; call fill_hashes first');
  // deno-lint-ignore no-explicit-any
  const rows: any[] = [];
  for (let last = 0; ;) {
    const { data, error } = await admin.from('photos').select('id,drop_hash,img_w,img_h,captured_at').not('drop_hash', 'is', null).gt('id', last).order('id').limit(1000);
    if (error) throw new Error('reading fingerprints: ' + error.message);
    if (!data?.length) return rows;
    rows.push(...data);
    last = data[data.length - 1].id;
  }
}

// Fill in the original filename / capture time on a site photo that doesn't have them yet
// (match files later with match_photo_file(filename, captured_at); camera numbers restart).
async function nameIt(id: number, filename: string, takenAt: string | null) {
  await admin.from('photos').update({ source_filename: filename }).eq('id', id).is('source_filename', null);
  if (takenAt) await admin.from('photos').update({ captured_at: takenAt }).eq('id', id).is('captured_at', null);
}

// master_only: put a print master on a photo that's already on the site. Never inserts a photo.
async function attachMaster(form: FormData, preview: File, master: FormDataEntryValue | null, filename: string,
  takenAt: string | null, sha: string | null, w: number | null, h: number | null, mw: number | null, mh: number | null) {
  if (!(master instanceof File)) return json({ attached: null, reason: 'master file missing' }, 400);
  if (Math.max(mw || 0, mh || 0) < MASTER_MIN_EDGE) return json({ attached: null, reason: 'master under ' + MASTER_MIN_EDGE + 'px' });
  if (sha) {
    const d = await admin.from('photo_assets').select('photo_id').eq('sha256', sha).eq('variant', 'print-master').limit(1).maybeSingle();
    if (d.data) return json({ attached: d.data.photo_id, already: true });
  }
  let target: number | null = +String(form.get('attach_to') || 0) || null;
  let how = 'attach_to';
  if (target) {
    const p = await admin.from('photos').select('id').eq('id', target).maybeSingle();
    if (!p.data) return json({ attached: null, reason: 'attach_to photo not found' });
  } else {
    const m = await admin.rpc('match_photo_file', { fname: filename, shot: takenAt });
    const rows = (m.data || []) as any[];
    const sure = rows.filter((r) => r.exact_day);
    if (sure.length === 1) { target = sure[0].id; how = 'filename+date'; }
    else if (sure.length > 1) return json({ attached: null, reason: 'several photos share this filename and date', candidates: sure.map((r) => r.id) });
  }
  if (!target) {
    // fall back to the perceptual hash of the preview (temp upload, removed straight after)
    const tmp = 'tmp/master_match_' + stamp() + '.jpg';
    const up = await admin.storage.from('photos').upload(tmp, preview, { contentType: 'image/jpeg', upsert: false });
    if (!up.error) {
      const ph = await dhash(admin.storage.from('photos').getPublicUrl(tmp).data.publicUrl);
      await admin.storage.from('photos').remove([tmp]);
      if (ph) {
        const all = await siteHashes();
        const aspect = w && h ? w / h : null;
        let best: { id: number; d: number } | null = null;
        for (const r of all) {
          if (aspect && r.img_w && r.img_h && Math.abs(r.img_w / r.img_h - aspect) > 0.03) continue;
          if (otherMoment(takenAt, r.captured_at)) continue;
          const d = hamming(ph, String(r.drop_hash));
          if (d <= NEAR_DUP && (!best || d < best.d)) best = { id: r.id, d };
        }
        if (best) { target = best.id; how = 'look ' + best.d; }
      }
    }
  }
  if (!target) return json({ attached: null, reason: 'no matching photo on the site' });

  const r = await putMaster(target, master, mw, mh, sha, false);
  if (r.error) return json({ error: r.error }, 500);
  await nameIt(target, filename, takenAt);
  return json({ attached: target, how, long_edge: Math.max(mw || 0, mh || 0) });
}

// Store a print master on an existing photo and make it the print default. onlyIfBetter: skip when
// the photo already has a master at least this big. Returns { attached } or { kept } or { error }.
async function putMaster(target: number, master: File, mw: number | null, mh: number | null, sha: string | null, onlyIfBetter: boolean): Promise<{ attached?: boolean; kept?: string; error?: string }> {
  const edge = Math.max(mw || 0, mh || 0);
  if (edge < MASTER_MIN_EDGE) return { kept: 'too small' };
  if (onlyIfBetter) {
    const cur = await admin.from('photo_assets').select('width,height').eq('photo_id', target).eq('variant', 'print-master');
    const best = Math.max(0, ...((cur.data || []) as any[]).map((a) => Math.max(a.width || 0, a.height || 0)));
    if (best >= edge) return { kept: 'existing master ' + best + 'px' };
  }
  const ext = (/\.([a-z0-9]{2,5})$/i.exec(master.name)?.[1] || 'jpg').toLowerCase();
  const mpath = target + '/master_' + Date.now() + '.' + ext;
  const mu = await admin.storage.from(MASTERS).upload(mpath, master, { contentType: master.type || 'image/jpeg', upsert: false });
  if (mu.error) return { error: 'original upload: ' + mu.error.message };
  await admin.from('photo_assets').update({ is_print_default: false }).eq('photo_id', target).eq('is_print_default', true);
  const ar = await admin.from('photo_assets').insert({ photo_id: target, variant: 'print-master', bucket: MASTERS, path: mpath, width: mw, height: mh, bytes: master.size, is_display_default: false, is_print_default: true, sha256: sha });
  if (ar.error) return { error: 'save version: ' + ar.error.message };
  return { attached: true };
}

async function poke(fn: string, tokenName: string, id: number) {
  const t = await admin.from('app_job_tokens').select('token').eq('name', tokenName).maybeSingle();
  if (!t.data) return;
  // fire and forget; the crons pick it up anyway if this fails
  fetch(`${URL_}/functions/v1/${fn}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-job-token': t.data.token }, body: JSON.stringify({ ids: [id] }) }).catch(() => {});
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const tok = req.headers.get('x-drop-token') || '';
  const t = await admin.from('app_job_tokens').select('token').eq('name', 'photo-drop').maybeSingle();
  if (!tok || !t.data || t.data.token !== tok) return json({ error: 'not allowed' }, 403);

  // JSON { fill_hashes: n }: only fill missing drop_hash values, nothing else
  if ((req.headers.get('content-type') || '').includes('application/json')) {
    const b = await req.json().catch(() => ({}));
    if (!b.fill_hashes) return json({ error: 'expected multipart form' }, 400);
    return json(await fillHashes(Math.min(150, Math.max(1, Number(b.fill_hashes) || 1))));
  }

  let form: FormData;
  try { form = await req.formData(); } catch { return json({ error: 'expected multipart form' }, 400); }
  const preview = form.get('preview');
  const master = form.get('master');
  if (!(preview instanceof File)) return json({ error: 'preview file missing' }, 400);
  const folder = String(form.get('folder') || 'web') === 'print' ? 'print' : 'web';
  const filename = String(form.get('filename') || preview.name || 'photo').slice(0, 200);
  const sha = String(form.get('sha256') || '').toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 64) || null;
  const w = +String(form.get('w') || 0) || null, h = +String(form.get('h') || 0) || null;
  const mw = +String(form.get('mw') || 0) || null, mh = +String(form.get('mh') || 0) || null;
  const cameraModel = String(form.get('camera_model') || '').slice(0, 80);
  const takenRaw = String(form.get('taken_at') || '');
  const takenAt = takenRaw && !isNaN(Date.parse(takenRaw)) ? new Date(takenRaw).toISOString() : null;
  const matchOnly = String(form.get('match_only') || '') === '1';
  const masterOnly = String(form.get('master_only') || '') === '1';
  if (masterOnly) return attachMaster(form, preview, master, filename, takenAt, sha, w, h, mw, mh);

  // duplicate? (same bytes already on the site, as print master or web image)
  if (sha) {
    const d = await admin.from('photo_assets').select('photo_id').eq('sha256', sha).limit(1).maybeSingle();
    if (d.data) {
      await nameIt(d.data.photo_id, filename, takenAt);
      if (matchOnly) return json({ matched: d.data.photo_id, exact: true });
      await admin.from('photo_drops').insert({ filename, folder, sha256: sha, camera_model: cameraModel, taken_at: takenAt, status: 'duplicate', duplicate_of: d.data.photo_id });
      return json({ duplicate: d.data.photo_id });
    }
  }

  // same filename + same capture day as a photo already on the site = the same photo. Never create
  // another one: give the existing photo this master if it's bigger, and log the drop as a duplicate.
  let possible: number | null = null; // weaker match: create, but leave hidden for Stuart to check
  if (!matchOnly) {
    const fm = await admin.rpc('match_photo_file', { fname: filename, shot: takenAt });
    const rows = (fm.data || []) as any[];
    const sure = rows.filter((r) => r.exact_day);
    if (sure.length === 1) {
      const got = master instanceof File ? await putMaster(sure[0].id, master, mw, mh, sha, true) : { kept: 'no master sent' };
      await nameIt(sure[0].id, filename, takenAt);
      await admin.from('photo_drops').insert({ filename, folder, sha256: sha, camera_model: cameraModel, taken_at: takenAt, status: 'duplicate', duplicate_of: sure[0].id });
      return json({ duplicate: sure[0].id, by: 'filename+date', master: got });
    }
    if (rows.length) possible = rows[0].id; // same name but date unknown or several candidates
  }

  const cam = cameraFrom(cameraModel);
  const bucket = bucketFor(cam);
  const path = 'photo_' + stamp() + '.jpg';
  const up = await admin.storage.from(bucket).upload(path, preview, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false });
  if (up.error) return json({ error: 'preview upload: ' + up.error.message }, 500);
  const src = admin.storage.from(bucket).getPublicUrl(path).data.publicUrl;

  // near duplicate of a photo already on the site (re-export or resize of the same frame)? Skip it, say which.
  const ph = (await dhash(src)) || (await dhash(src));
  if (!ph && !matchOnly) { // can't check for a repeat, so don't add it; the Mac tries again next run
    await admin.storage.from(bucket).remove([path]);
    return json({ error: 'repeat check: could not fingerprint the preview' }, 500);
  }
  if (ph) {
    // deno-lint-ignore no-explicit-any
    let all: any[];
    try { all = await siteHashes(); } catch (e) {
      await admin.storage.from(bucket).remove([path]);
      return json({ error: 'repeat check: ' + (e as Error).message }, 500);
    }
    const aspect = w && h ? w / h : null;
    let best: { id: number; d: number } | null = null;
    for (const r of all) {
      if (aspect && r.img_w && r.img_h && Math.abs(r.img_w / r.img_h - aspect) > 0.03) continue; // different shape, different frame
      const d = hamming(ph, String(r.drop_hash));
      if (d <= NEAR_DUP && !otherMoment(takenAt, r.captured_at) && (!best || d < best.d)) best = { id: r.id, d };
      if (d <= NEAR_DUP * 2 && !possible) possible = r.id;
    }
    if (matchOnly) {
      await admin.storage.from(bucket).remove([path]);
      if (!best) return json({ matched: null });
      await nameIt(best.id, filename, takenAt);
      const m = await admin.from('photo_assets').select('id').eq('photo_id', best.id).eq('variant', 'print-master').limit(1);
      return json({ matched: best.id, distance: best.d, existing_has_master: !!(m.data && m.data.length), this_long_edge: Math.max(mw || 0, mh || 0) });
    }
    if (best) {
      await admin.storage.from(bucket).remove([path]);
      const m = await admin.from('photo_assets').select('id').eq('photo_id', best.id).eq('variant', 'print-master').limit(1);
      const hasMaster = !!(m.data && m.data.length);
      const got = master instanceof File ? await putMaster(best.id, master, mw, mh, sha, true) : { kept: 'no master sent' };
      await nameIt(best.id, filename, takenAt);
      await admin.from('photo_drops').insert({ filename, folder, sha256: sha, camera_model: cameraModel, taken_at: takenAt, status: 'duplicate', duplicate_of: best.id });
      return json({ duplicate: best.id, near: true, distance: best.d, existing_had_master: hasMaster, master: got, this_long_edge: Math.max(mw || 0, mh || 0) });
    }
  }

  if (matchOnly) { await admin.storage.from(bucket).remove([path]); return json({ matched: null, note: 'no hash' }); }

  const span = w && h ? (h > w ? 'tall' : w / h >= 2 ? 'span-2' : '') : '';
  const ins = await admin.from('photos').insert({
    src, tags: null, span, camera: cam, for_sale: false, hidden: true, img_w: w, img_h: h, drop_hash: ph,
    source_filename: filename, captured_at: takenAt,
  }).select('id').single();
  if (ins.error) return json({ error: 'save photo: ' + ins.error.message }, 500);
  const id = ins.data.id as number;

  const assets: any[] = [{ photo_id: id, variant: 'preview', bucket, path, width: w, height: h, bytes: preview.size, is_display_default: true, is_print_default: false, sha256: master instanceof File ? null : sha }];
  if (master instanceof File && Math.max(mw || 0, mh || 0) >= MASTER_MIN_EDGE) {
    const ext = (/\.([a-z0-9]{2,5})$/i.exec(master.name)?.[1] || 'jpg').toLowerCase();
    const mpath = id + '/master_' + Date.now() + '.' + ext;
    const mu = await admin.storage.from(MASTERS).upload(mpath, master, { contentType: master.type || 'image/jpeg', upsert: false });
    if (mu.error) return json({ error: 'original upload: ' + mu.error.message, id }, 500);
    assets.push({ photo_id: id, variant: 'print-master', bucket: MASTERS, path: mpath, width: mw, height: mh, bytes: master.size, is_display_default: false, is_print_default: true, sha256: sha });
  } else if (master instanceof File) {
    assets[0].sha256 = sha; // too small to print big; the web image is all we keep
  }
  const ar = await admin.from('photo_assets').insert(assets);
  if (ar.error) return json({ error: 'save versions: ' + ar.error.message, id }, 500);
  if (takenAt) await admin.from('photo_geo').upsert({ photo_id: id, taken_at: takenAt, source: 'drop-exif' }, { onConflict: 'photo_id' });
  // possible duplicate: stays hidden (publish_titled_drops only publishes status 'review'); Drop Inbox asks Stuart
  await admin.from('photo_drops').insert({ photo_id: id, filename, folder, sha256: sha, camera_model: cameraModel, taken_at: takenAt,
    ...(possible ? { status: 'possible_duplicate', duplicate_of: possible } : {}) });

  await poke('auto-title-photos', 'auto-title', id);
  await poke('smart-tag-photos', 'smart-tag', id);
  return json({ id, hidden: true, master: assets.length > 1, ...(possible ? { possible_duplicate_of: possible } : {}) });
});
