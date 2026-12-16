// smart-tag-photos: Claude's own in-depth tags for every photo, for internal search in /mr.manager
// and for "Similar photos" on the public photo view (through similar_photos_public, ids only).
//
// Writes ONLY public.photo_smart_tags. Never touches photos.tags (Stuart's tags), titles,
// or anything public. Two layers per photo:
//   1. Colour, measured from the pixels (k-means on a 160px render): a 6-swatch palette with
//      hex + family name + share of frame, colour families present, brightness, saturation, warmth.
//   2. Words, from a vision model: subjects, setting, mood, light, composition, style, free
//      association keywords (Cosmos-style), book/series candidates (e.g. "reflections"), a summary.
//
// Runs on its own: pg_cron job "smart-tag-photos" every 30 min while any photo has no smart tags
// (token name 'smart-tag' in public.app_job_tokens). Also callable by a signed-in site admin.
// Body (optional): { ids?: number[], limit?: number, retag?: boolean }
// AI (Dec 16 2026): Cloudflare Workers AI first, through the photos Worker
// (https://photos.stuartsingleton.com/internal/vision-tag, Bearer = app_job_tokens 'agent-photos').
// Then GEMINI_API_KEY, then ANTHROPIC_API_KEY, only if those secrets are set and working.
// Gemini's prepaid credits ran out on Dec 14 2026, which is what stopped tagging.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { encodeBase64 } from 'jsr:@std/encoding@1/base64';
import { decode } from 'https://deno.land/x/imagescript@1.3.0/mod.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-job-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const URL_ = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const MODEL_TAG = 'smart-tag v2';
const CF_VISION_URL = 'https://photos.stuartsingleton.com/internal/vision-tag';

// Series = possible books / collections. The model may add others, lowercase plural nouns.
const SERIES = ['reflections', 'silhouettes', 'windows and doors', 'neon nights', 'long exposures', 'symmetry', 'minimal',
  'golden hour', 'blue hour', 'fog and mist', 'street', 'live music', 'portraits', 'architecture lines', 'water',
  'signs and type', 'motion', 'abstract', 'shadows', 'skylines', 'textures', 'flowers', 'animals', 'cars', 'interiors',
  'people in places', 'film look', 'black and white'];

const LIST = { type: 'array', items: { type: 'string' } };
const SCHEMA = {
  type: 'object',
  properties: {
    subjects: LIST, setting: LIST, mood: LIST, light: LIST, composition: LIST, style: LIST, keywords: LIST, series: LIST,
    people_count: { type: 'integer' },
    print_appeal: { type: 'integer' },
    summary: { type: 'string' },
  },
  required: ['subjects', 'setting', 'mood', 'light', 'composition', 'style', 'keywords', 'series', 'people_count', 'print_appeal', 'summary'],
  additionalProperties: false,
};

const SYSTEM = `You tag fine art photos for Stuart Singleton's private photo catalog so he can search it by words and feelings, like cosmos.so. Tags are internal and never shown to buyers. Look closely at the image and return the JSON fields. All tags lowercase, 1 to 3 words each, no duplicates across fields, no place names (place lives elsewhere), no camera names.

- subjects (3-8): concrete things you can point at. "neon sign", "brick wall", "river", "guitarist", "palm trees".
- setting (1-3): "city street", "hotel lobby", "forest", "concert stage", "beach", "museum".
- mood (2-5): how it feels. "lonely", "dreamy", "nostalgic", "electric", "calm", "eerie", "romantic", "gritty".
- light (1-4): "golden hour", "blue hour", "night", "overcast", "harsh sun", "backlit", "neon glow", "window light", "low key", "high key".
- composition (2-5): "reflection", "symmetry", "leading lines", "frame within frame", "negative space", "silhouette", "close up", "wide", "layers", "rule of thirds", "centered", "top down", "motion blur", "shallow focus", "pattern".
- style (1-4): "black and white", "film grain", "high contrast", "muted", "vivid", "pastel", "cinematic", "documentary", "surreal", "double exposure", "long exposure".
- keywords (8-15): free association words a person might type to find this photo or that this photo evokes, including ones not literally visible. "summer", "solitude", "americana", "1970s", "wanderlust", "quiet morning".
- series (0-4): which of Stuart's possible books or collections this fits. Pick from: ${SERIES.join(', ')}. Add a new lowercase plural only if clearly better. "reflections" means a reflection is a real part of the picture (water, glass, mirror, puddle, chrome), not a tiny incidental one.
- people_count: number of clearly visible people (0 if none, 10 for a crowd).
- print_appeal: 1 to 5, how well this would sell as a wall print (5 = striking, clean, emotional; 1 = snapshot or record shot). Be honest.
- summary: one plain sentence, 10 to 25 words, describing the picture for search.`;

type Photo = { id: number; src: string; tags: string | null; title: string | null; description: string | null; img_w: number | null; img_h: number | null };

async function fetchRender(src: string, width: number): Promise<Uint8Array> {
  const clean = src.split('?')[0];
  const render = clean.replace('/object/public/', '/render/image/public/') + `?width=${width}&quality=80&resize=contain`;
  for (const u of [render, clean]) {
    for (let a = 1; a <= 3; a++) {
      const r = await fetch(u);
      if (r.ok) {
        const buf = new Uint8Array(await r.arrayBuffer());
        if (buf.length > 4 * 1048576) break;
        return buf;
      }
      if (r.status === 429) await new Promise((s) => setTimeout(s, a * 2000)); else break;
    }
  }
  throw new Error('could not download image');
}

// ---------- colour ----------
const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
function hsl(r: number, g: number, b: number) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60; if (h < 0) h += 360;
  return { h, s, l };
}
export function colorName(r: number, g: number, b: number): string {
  const { h, s, l } = hsl(r, g, b);
  if (l < 0.1) return 'black';
  if (l > 0.92 && s < 0.25) return 'white';
  if (s < 0.12 || (l < 0.2 && s < 0.25)) return l > 0.75 ? 'white' : l < 0.18 ? 'black' : 'gray';
  if (h >= 10 && h < 45 && l < 0.42) return 'brown';
  if (h >= 30 && h < 55 && s < 0.35 && l >= 0.55) return 'beige';
  if (h < 12 || h >= 345) return l > 0.7 ? 'pink' : 'red';
  if (h < 40) return 'orange';
  if (h < 66) return 'yellow';
  if (h < 160) return 'green';
  if (h < 195) return 'teal';
  if (h < 255) return 'blue';
  if (h < 290) return 'purple';
  return 'pink';
}

function palette(img: any) {
  const px = img.bitmap as Uint8ClampedArray;
  const n = px.length / 4;
  const step = Math.max(1, Math.floor(n / 12000));
  const pts: number[][] = [];
  let lum = 0, sat = 0, warm = 0;
  for (let i = 0; i < n; i += step) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    pts.push([r, g, b]);
    const c = hsl(r, g, b);
    lum += c.l; sat += c.s * (1 - Math.abs(2 * c.l - 1)); warm += (r - b) / 255;
  }
  // k-means, k = 6, seeded across the luminance range so dark and light areas both get a centre
  const K = 6;
  const sorted = [...pts].sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
  let cent = Array.from({ length: K }, (_, k) => [...sorted[Math.floor((k + 0.5) * sorted.length / K)]]);
  let assign = new Int32Array(pts.length);
  for (let it = 0; it < 10; it++) {
    const sum = Array.from({ length: K }, () => [0, 0, 0, 0]);
    for (let i = 0; i < pts.length; i++) {
      let best = 0, bd = Infinity;
      for (let k = 0; k < K; k++) {
        const d = (pts[i][0] - cent[k][0]) ** 2 + (pts[i][1] - cent[k][1]) ** 2 + (pts[i][2] - cent[k][2]) ** 2;
        if (d < bd) { bd = d; best = k; }
      }
      assign[i] = best;
      sum[best][0] += pts[i][0]; sum[best][1] += pts[i][1]; sum[best][2] += pts[i][2]; sum[best][3]++;
    }
    cent = sum.map((s, k) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : cent[k]));
  }
  const counts = new Array(K).fill(0);
  for (const a of assign) counts[a]++;
  const sw = cent.map((c, k) => ({ hex: '#' + hex2(c[0]) + hex2(c[1]) + hex2(c[2]), name: colorName(c[0], c[1], c[2]), pct: Math.round((counts[k] / pts.length) * 1000) / 10 }))
    .filter((s) => s.pct > 0).sort((a, b) => b.pct - a.pct);
  // colour families: total share per name; >= 8% counts, plus any vivid accent >= 3%
  const fam = new Map<string, number>();
  sw.forEach((s) => fam.set(s.name, (fam.get(s.name) || 0) + s.pct));
  const vivid = new Set(sw.filter((s) => { const [r, g, b] = [1, 3, 5].map((o) => parseInt(s.hex.slice(o, o + 2), 16)); const c = hsl(r, g, b); return c.s > 0.55 && c.l > 0.25 && c.l < 0.8 && s.pct >= 3; }).map((s) => s.name));
  const names = [...fam.entries()].filter(([nm, p]) => p >= 8 || vivid.has(nm)).sort((a, b) => b[1] - a[1]).map(([nm]) => nm);
  const chromatic = sw.find((s) => !['black', 'white', 'gray'].includes(s.name) && s.pct >= 8);
  return {
    palette: sw,
    color_names: names,
    dominant_color: chromatic?.name || sw[0]?.name || null,
    brightness: Math.round((lum / pts.length) * 100),
    saturation: Math.round((sat / pts.length) * 100),
    warmth: Math.max(-100, Math.min(100, Math.round((warm / pts.length) * 250))),
  };
}

// ---------- words ----------
let cfToken: string | null | undefined;
async function askCloudflare(prompt: string, img: { data: string; mime: string }): Promise<{ out: any; model: string }> {
  if (cfToken === undefined) {
    const t = await admin.from('app_job_tokens').select('token').eq('name', 'agent-photos').maybeSingle();
    cfToken = t.data?.token ?? null;
  }
  if (!cfToken) throw new Error('cloudflare: no agent-photos token');
  const r = await fetch(CF_VISION_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfToken}` },
    body: JSON.stringify({ system: SYSTEM, prompt, image_b64: img.data, mime: img.mime, schema: SCHEMA }),
  });
  if (!r.ok) throw new Error('cloudflare ' + r.status + ': ' + (await r.text()).slice(0, 200));
  const d = await r.json();
  if (!d?.out) throw new Error('cloudflare: empty answer');
  return { out: d.out, model: 'cf ' + String(d.model || '').replace('@cf/', '') };
}

async function askGemini(g: string, prompt: string, img: { data: string; mime: string }): Promise<{ out: any; model: string }> {
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': g },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM + '\n\nReply with ONE JSON object matching this schema:\n' + JSON.stringify(SCHEMA) }] },
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: img.mime, data: img.data } }, { text: prompt }] }],
      generationConfig: { temperature: 0.4, maxOutputTokens: 8192, responseMimeType: 'application/json' },
    }),
  });
  if (!r.ok) throw new Error('gemini ' + r.status + ': ' + (await r.text()).slice(0, 200));
  const d = await r.json();
  const text = (d.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join('');
  return { out: JSON.parse(text), model: 'gemini-flash-latest' };
}

async function askAnthropic(a: string, prompt: string, img: { data: string; mime: string }): Promise<{ out: any; model: string }> {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': a, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6', max_tokens: 1500, system: SYSTEM,
      tools: [{ name: 'photo_tags', description: 'Search tags for this photo', input_schema: SCHEMA }],
      tool_choice: { type: 'tool', name: 'photo_tags' },
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.data } }, { type: 'text', text: prompt }] }],
    }),
  });
  if (!r.ok) throw new Error('anthropic ' + r.status + ': ' + (await r.text()).slice(0, 200));
  const d = await r.json();
  return { out: d.content.find((b: any) => b.type === 'tool_use')?.input, model: 'claude-sonnet-4-6' };
}

async function ask(prompt: string, img: { data: string; mime: string }): Promise<{ out: any; model: string }> {
  const errors: string[] = [];
  try { return await askCloudflare(prompt, img); } catch (e) { errors.push(String((e as any)?.message || e).slice(0, 160)); }
  const g = Deno.env.get('GEMINI_API_KEY');
  if (g) { try { return await askGemini(g, prompt, img); } catch (e) { errors.push(String((e as any)?.message || e).slice(0, 120)); } }
  const a = Deno.env.get('ANTHROPIC_API_KEY');
  if (a) { try { return await askAnthropic(a, prompt, img); } catch (e) { errors.push(String((e as any)?.message || e).slice(0, 120)); } }
  throw new Error(errors.join(' | ') || 'no AI available');
}

const clean = (v: unknown, max: number) => {
  const seen = new Set<string>();
  return (Array.isArray(v) ? v : []).map((x) => String(x).toLowerCase().replace(/[—–]/g, ' ').replace(/[^a-z0-9&' -]/g, '').replace(/\s+/g, ' ').trim())
    .filter((x) => x && x.length <= 40 && !seen.has(x) && seen.add(x)).slice(0, max);
};

async function tagOne(p: Photo) {
  const small = await fetchRender(p.src, 160);
  const img = await decode(small);
  const col = palette(img);
  const big = await fetchRender(p.src, 1024);
  const prompt = [
    `Photo #${p.id}.`,
    `Stuart's own tags (hints, may be incomplete): ${p.tags || '(none)'}`,
    p.title ? `Title: ${p.title}` : '',
    p.description ? `Description: ${p.description}` : '',
    `Measured colours (share of frame): ${col.palette.map((s) => `${s.name} ${s.hex} ${s.pct}%`).join(', ')}`,
  ].filter(Boolean).join('\n');
  const { out, model } = await ask(prompt, { data: encodeBase64(big), mime: 'image/jpeg' });
  if (!out) throw new Error('empty model answer');
  const subjects = clean(out.subjects, 10), keywords = clean(out.keywords, 18);
  if (!subjects.length && !keywords.length) throw new Error('model answer had no tags');
  const w = p.img_w || img.width, h = p.img_h || img.height;
  const row = {
    photo_id: p.id,
    ...col,
    subjects, setting: clean(out.setting, 4), mood: clean(out.mood, 6), light: clean(out.light, 5),
    composition: clean(out.composition, 6), style: clean(out.style, 5), keywords, series: clean(out.series, 5),
    people_count: Number.isFinite(+out.people_count) ? Math.max(0, Math.min(99, Math.round(+out.people_count))) : null,
    print_appeal: Number.isFinite(+out.print_appeal) ? Math.max(1, Math.min(5, Math.round(+out.print_appeal))) : null,
    summary: typeof out.summary === 'string' ? out.summary.replace(/[—–]/g, ', ').slice(0, 300) : null,
    orientation: w && h ? (Math.abs(w - h) / Math.max(w, h) < 0.06 ? 'square' : w > h ? 'landscape' : 'portrait') : null,
    model: MODEL_TAG + ' / ' + model,
    tagged_at: new Date().toISOString(),
  };
  const up = await admin.from('photo_smart_tags').upsert(row, { onConflict: 'photo_id' });
  if (up.error) throw up.error;
  await admin.from('smart_tag_failures').delete().eq('photo_id', p.id);
  return { id: p.id, model, colors: row.color_names, series: row.series, mood: row.mood };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const jobToken = req.headers.get('x-job-token');
  let ok = false;
  if (jobToken) {
    const t = await admin.from('app_job_tokens').select('token').eq('name', 'smart-tag').maybeSingle();
    ok = !!t.data && t.data.token === jobToken;
  } else {
    const auth = req.headers.get('Authorization') || '';
    const user = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } });
    const { data } = await user.rpc('is_site_admin');
    ok = data === true;
  }
  if (!ok) return json({ error: 'not allowed' }, 403);

  let body: any = {};
  try { body = await req.json(); } catch { /* defaults */ }
  const limit = Math.min(20, Math.max(1, +body.limit || 10));

  let todo: Photo[] = [];
  const cols = 'id,src,tags,title,description,img_w,img_h';
  if (Array.isArray(body.ids) && body.ids.length) {
    const ids = body.ids.map(Number).filter(Boolean).slice(0, 50);
    const r = await admin.from('photos').select(cols).in('id', ids);
    if (r.error) return json({ error: r.error.message }, 500);
    const have = body.retag ? new Set<number>() : new Set(((await admin.from('photo_smart_tags').select('photo_id').in('photo_id', ids)).data || []).map((x: any) => x.photo_id));
    todo = (r.data as Photo[]).filter((p) => !have.has(p.id));
  } else {
    const r = await admin.rpc('photos_needing_smart_tags', { lim: limit });
    if (r.error) return json({ error: r.error.message }, 500);
    todo = r.data as Photo[];
  }
  if (!todo.length) return json({ done: [], failed: [], remaining: 0 });

  const done: any[] = [], failed: any[] = [];
  const started = Date.now();
  // two at a time keeps us well inside the time limit and the model's rate limit
  for (let i = 0; i < todo.length; i += 2) {
    if (Date.now() - started > 100_000) break;
    const res = await Promise.allSettled(todo.slice(i, i + 2).map(tagOne));
    res.forEach((r, j) => r.status === 'fulfilled' ? done.push(r.value) : failed.push({ id: todo[i + j].id, error: String((r.reason as any)?.message || r.reason).slice(0, 300) }));
  }
  // remember failures so one broken image can't block the queue (skipped after 3 tries)
  for (const f of failed) await admin.rpc('smart_tag_note_failure', { pid: f.id, err: f.error });
  const left = await admin.rpc('photos_needing_smart_tags_count');
  return json({ done, failed, remaining: left.data ?? null });
});
