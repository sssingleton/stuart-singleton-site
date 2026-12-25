// photo-web-swap: replace the web image of a photo that is already on the site, from the Mac.
// Does what "upload preview" in /mr.manager does. Never creates a photo, never touches the print master,
// and keeps the old file and its photo_assets row, so a swap can be undone.
//
// Auth: header x-drop-token = app_job_tokens.token where name = 'photo-drop' (same token as photo-drop-intake).
// Body: multipart/form-data
//   preview      (file, required)  sRGB JPEG, long edge 1000 to 2048
//   photo_id     (required)
//   current_src  (required)        the photo's src right now; a mismatch stops the swap
//   sha256       (required)        of preview; checked against the bytes received
// A JPEG with an EXIF rotation tag is refused: save it upright first.
// Returns { swapped: id, src, old_src }. Undo: set photos.src back to old_src and flip is_display_default.

import { createClient } from 'npm:@supabase/supabase-js@2';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const MAX_BYTES = 8 * 1024 * 1024;

// Pixel size from the JPEG itself, so a wrong form value can't end up on the site.
function jpegSize(b: Uint8Array): { w: number; h: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b[i + 5] * 256 + b[i + 6], w: b[i + 7] * 256 + b[i + 8] };
    i += 2 + b[i + 2] * 256 + b[i + 3];
  }
  return null;
}

// True when the EXIF orientation tag says the pixels are not stored upright.
function rotated(b: Uint8Array): boolean {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 2; i + 4 < b.length && b[i] === 0xff && b[i + 1] !== 0xda; i += 2 + v.getUint16(i + 2)) {
    if (b[i + 1] !== 0xe1 || i + 18 > b.length || v.getUint32(i + 4) !== 0x45786966) continue; // "Exif"
    const t = i + 10, le = v.getUint16(t) === 0x4949;
    const d = t + v.getUint32(t + 4, le);
    if (d + 2 > b.length) return false;
    for (let k = 0, n = v.getUint16(d, le); k < n && d + 14 + k * 12 <= b.length; k++) {
      const e = d + 2 + k * 12;
      if (v.getUint16(e, le) === 0x0112) return v.getUint16(e + 8, le) > 1;
    }
  }
  return false;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const tok = req.headers.get('x-drop-token') || '';
  const t = await admin.from('app_job_tokens').select('token').eq('name', 'photo-drop').maybeSingle();
  if (!tok || !t.data || t.data.token !== tok) return json({ error: 'not allowed' }, 403);

  let form: FormData;
  try { form = await req.formData(); } catch { return json({ error: 'expected multipart form' }, 400); }
  const file = form.get('preview');
  const id = Number(form.get('photo_id'));
  const currentSrc = String(form.get('current_src') || '');
  const sent = String(form.get('sha256') || '').toLowerCase();
  if (!(file instanceof File) || !Number.isInteger(id) || id < 1 || !currentSrc || !sent) return json({ error: 'preview, photo_id, current_src and sha256 are required' }, 400);
  if (file.size > MAX_BYTES) return json({ error: 'web image over 8 MB' }, 400);

  const bytes = new Uint8Array(await file.arrayBuffer());
  const size = jpegSize(bytes);
  if (!size) return json({ error: 'not a JPEG' }, 400);
  if (rotated(bytes)) return json({ error: 'JPEG has an EXIF rotation tag; save it upright first' }, 400);
  const edge = Math.max(size.w, size.h);
  if (edge < 1000 || edge > 2048) return json({ error: `long edge ${edge}px, expected 1000 to 2048` }, 400);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const sha = Array.from(digest, (x) => x.toString(16).padStart(2, '0')).join('');
  if (sent !== sha) return json({ error: 'file changed on the way (sha256 differs)' }, 400);

  const p = await admin.from('photos').select('id,src,img_w,img_h').eq('id', id).maybeSingle();
  if (p.error) return json({ error: 'reading photo: ' + p.error.message }, 500);
  if (!p.data) return json({ error: 'no photo with that id' }, 404);
  if (p.data.src !== currentSrc) return json({ error: 'current_src does not match', src: p.data.src }, 409);
  const bucket = /\/object\/public\/(photos(?:-[a-z0-9]+)?)\//.exec(currentSrc)?.[1];
  if (!bucket) return json({ error: 'current image is not in a photos bucket' }, 409);

  // keep new files apart from the admin page's photo_<time>.jpg names
  const path = `photo_${Date.now()}_${sha.slice(0, 6)}.jpg`;
  const up = await admin.storage.from(bucket).upload(path, bytes, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false });
  if (up.error) return json({ error: 'upload: ' + up.error.message }, 500);
  const src = admin.storage.from(bucket).getPublicUrl(path).data.publicUrl;

  const old = await admin.from('photo_assets').select('id').eq('photo_id', id).eq('is_display_default', true);
  const oldIds = (old.data || []).map((r) => r.id);
  // New row first, src second, old flags last: a failure at any step leaves the old picture showing.
  const ins = old.error ? old : await admin.from('photo_assets').insert({
    photo_id: id, variant: 'preview', bucket, path, width: size.w, height: size.h, bytes: bytes.length,
    is_display_default: true, is_print_default: false, sha256: sha,
  });
  if (ins.error) {
    await admin.storage.from(bucket).remove([path]);
    return json({ error: 'save version: ' + ins.error.message }, 500);
  }
  const upd = await admin.from('photos').update({ src, img_w: size.w, img_h: size.h }).eq('id', id).eq('src', currentSrc).select('id');
  if (upd.error || !upd.data?.length) {
    // The reply can get lost after the change went through, so look before cleaning up.
    const now = await admin.from('photos').select('src').eq('id', id).maybeSingle();
    if (now.error || now.data?.src === src) return json({ error: 'not sure the switch finished; check the photo', src, old_src: currentSrc }, 500);
    await admin.from('photo_assets').delete().eq('photo_id', id).eq('path', path);
    await admin.storage.from(bucket).remove([path]);
    // the insert above already put the new size on the photo
    await admin.from('photos').update({ img_w: p.data.img_w, img_h: p.data.img_h }).eq('id', id).eq('src', currentSrc);
    return json({ error: 'switch image: ' + (upd.error?.message || 'photo changed meanwhile') }, 500);
  }
  let note: string | undefined;
  if (oldIds.length) {
    const off = await admin.from('photo_assets').update({ is_display_default: false }).in('id', oldIds);
    if (off.error) note = 'old version still flagged as display default: ' + off.error.message;
    // that update fires sync_photo_dims with the old size; put the new size back
    await admin.from('photos').update({ img_w: size.w, img_h: size.h }).eq('id', id);
  }
  return json({ swapped: id, src, old_src: currentSrc, width: size.w, height: size.h, ...(note ? { note } : {}) });
});
