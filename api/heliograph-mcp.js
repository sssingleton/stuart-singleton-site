// /mcp/sunbalance (and the original /mcp/heliograph, kept working): Sunbalance, the Sunbalance lab's engine as an MCP server (Streamable HTTP, stateless JSON-RPC).
// Quiet free beta per Decision 325: sun_white_balance + sun_pack, and after dark night_white_balance + night_pack (Sunbalance Night). No paid tiers,
// no Triad pack, no upsell copy here until Stuart launches the paid pack.
// Same maths as the lab (labs/heliograph/core.js, wrapped by tools/heliograph-mcp/build.js).
// Privacy: coordinates are used for the calculation only and never stored. Only the tool's name is counted (_lib/mcp-log.mjs), and the
// .xmp it returns carries the sun height and Kelvin, not the place.
import S from './_lib/heliograph-core.js';
import PACK from './_lib/sunbalance-pack.js';
import NIGHT, { GROUP as NIGHT_GROUP } from './_lib/sunbalance-night-pack.js';
import tzlookup from './_lib/tz-lookup.js';
import { mcpLogger, clientName } from './_lib/mcp-log.mjs';

export const config = { runtime: 'edge' };

const ICONS = [
  { src: 'https://stuartsingleton.com/labs/heliograph/icon.svg', mimeType: 'image/svg+xml', sizes: ['any'] },
  { src: 'https://stuartsingleton.com/labs/heliograph/icon.png', mimeType: 'image/png', sizes: ['512x512'] },
];
const SERVER = {
  name: 'sunbalance', title: 'Sunbalance by Stuart Singleton', version: '0.3.2',
  websiteUrl: 'https://stuartsingleton.com/sunbalance', icons: ICONS,
};
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SITE = 'https://stuartsingleton.com/sunbalance';
const INSTRUCTIONS =
  'Sunbalance gives a photo a white balance from the sun. Get the light right first, then the look. ' +
  'Use sun_white_balance when you know when and where a photo was taken (EXIF time + GPS, or a place name): ' +
  'it returns the sun height, the modelled colour temperature of the light and a Lightroom/Camera Raw .xmp preset. ' +
  'Use sun_pack for the 11 ready-made Sunbalance presets (blue hour to high sun, shade, overcast) when there is no time or place. ' +
  'After dark use night_white_balance: pick the light (moon, candle, tungsten, warm or cool LED, fluorescent, sodium or LED street light, or mixed blue hour + lamps); ' +
  'for the moon give the time and place and it works out the moon height and phase. night_pack has the 10 Sunbalance Night presets. ' +
  'Kelvin values are true only for raw files; on JPEG/HEIC treat them as a relative shift. Built by Nashville photographer Stuart Singleton.';

const TOOLS = [
  {
    name: 'sun_white_balance',
    title: 'Sun white balance',
    description:
      'Work out the white balance for a photo from when and where it was taken. Give the capture time and a place ' +
      '(latitude/longitude, or a place name). Returns how high the sun was, the modelled colour temperature of the light, ' +
      'a Lightroom temperature and a ready-to-import .xmp preset, plus the nearest Sunbalance Pack preset. ' +
      'Use it when a photo looks too warm or too cool and you know its time and place, or to pick a starting white balance before grading.',
    inputSchema: {
      type: 'object',
      properties: {
        time: { type: 'string', description: 'Capture time, ISO 8601. With a UTC offset ("2026-11-24T16:42:00-06:00") it is used as is; without one ("2026-11-24T16:42") it is read as local time at the place.' },
        latitude: { type: 'number', minimum: -90, maximum: 90, description: 'Degrees, north positive.' },
        longitude: { type: 'number', minimum: -180, maximum: 180, description: 'Degrees, east positive.' },
        place: { type: 'string', description: 'Place name, used only when latitude/longitude are not given (looked up on OpenStreetMap).' },
        altitude_m: { type: 'number', minimum: -500, maximum: 9000, description: 'Metres above sea level. If left out it is looked up for the coordinates (falls back to 150 m).' },
        light: { type: 'string', enum: ['sun', 'shade', 'overcast'], default: 'sun', description: 'What lit the subject. sun = the direct beam, which warms as the sun gets lower. shade = lit by blue sky only, much cooler, near the Open Shade preset. overcast = cloud light, near the Overcast presets. Sun height still matters, but far less for shade and overcast.' },
        haze: { type: 'number', minimum: 0, maximum: 1, default: 0.3, description: '0 = crystal clear air, 1 = heavy haze.' },
        neutral: { type: 'number', minimum: 0, maximum: 1, default: 0.7, description: 'How far toward neutral to correct. 1 = fully neutral, 0 = keep all of the light\'s mood. Default 0.7 keeps 30% of the mood.' },
        tint: { type: 'integer', minimum: -150, maximum: 150, default: 0, description: 'Lightroom tint written into the preset.' },
        include_xmp: { type: 'boolean', default: true, description: 'Include the .xmp preset text.' },
      },
      required: ['time'],
      additionalProperties: false,
    },
    icons: ICONS,
    annotations: { title: 'Sun white balance', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'sun_pack',
    title: 'Sunbalance Pack',
    description:
      'The free Sunbalance Pack: 11 Lightroom/Camera Raw white balance presets built from the sun model, one per kind of daylight ' +
      '(Blue Hour Deep, Blue Hour, Afterglow, Sunset Sliver, Golden Hour, Low Sun, Mid Morning, High Sun, Open Shade, Overcast Low Sun, Overcast). ' +
      'Lists them with when to use each. Ask for one preset (by number or name) or all of them to get the .xmp files. ' +
      'The numbers are fixed, built for Nashville defaults (150 m, haze 0.3, 70% toward neutral). When the capture time and place are known, sun_white_balance is more accurate.',
    inputSchema: {
      type: 'object',
      properties: {
        preset: { type: 'string', description: 'Number ("05") or name ("Golden Hour") of one preset to return with its .xmp.' },
        include_xmp: { type: 'boolean', default: false, description: 'Return the .xmp text for every preset (about 20 KB).' },
      },
      additionalProperties: false,
    },
    icons: ICONS,
    annotations: { title: 'Sunbalance Pack', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'night_white_balance',
    title: 'Night white balance',
    description:
      'White balance for photos after dark or under artificial light. Pick what lit the subject: moon, candle, tungsten, warm_led, cool_led, ' +
      'fluorescent, sodium (orange street lights), led_street, or mixed (blue-hour or night sky plus lamps, most city night shots). ' +
      'Returns the colour temperature of that light, a Lightroom temp and tint (tint takes out the green of LED, fluorescent and sodium) and a .xmp preset, ' +
      'plus the nearest Sunbalance Night preset. For moon, give the capture time and place: it works out the moon height and phase, ' +
      'and says when the moon was down or too thin to light anything. For mixed, a time and place set the sky colour from the sun height.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['moon', 'candle', 'tungsten', 'warm_led', 'cool_led', 'fluorescent', 'sodium', 'led_street', 'mixed'], description: 'What lit the subject.' },
        lamp: { type: 'string', enum: ['candle', 'tungsten', 'warm_led', 'cool_led', 'fluorescent', 'sodium', 'led_street'], default: 'tungsten', description: 'For mixed only: the lamp mixed with the sky.' },
        time: { type: 'string', description: 'Capture time, ISO 8601 (same rules as sun_white_balance). Needed for moon; optional for mixed.' },
        latitude: { type: 'number', minimum: -90, maximum: 90 },
        longitude: { type: 'number', minimum: -180, maximum: 180 },
        place: { type: 'string', description: 'Place name, used only when latitude/longitude are not given.' },
        altitude_m: { type: 'number', minimum: -500, maximum: 9000 },
        haze: { type: 'number', minimum: 0, maximum: 1, default: 0.3, description: 'Moon only: 0 = clear air, 1 = heavy haze.' },
        neutral: { type: 'number', minimum: 0, maximum: 1, description: 'How far toward neutral to correct the warmth or coolness. Default 1 (fully neutral) for everything except sodium (0.7) and candle (0.73, so flames stay amber). Go lower to keep more of the glow. Tint is always corrected in full.' },
        tint: { type: 'integer', minimum: -150, maximum: 150, description: 'Override the Lightroom tint.' },
        include_xmp: { type: 'boolean', default: true },
      },
      required: ['source'],
      additionalProperties: false,
    },
    icons: ICONS,
    annotations: { title: 'Night white balance', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'night_pack',
    title: 'Sunbalance Night pack',
    description:
      'The free Sunbalance Night pack: 10 Lightroom/Camera Raw white balance presets for after dark (Candlelight, Tungsten, Warm LED, Cool LED, Fluorescent, ' +
      'Sodium Street Light, LED Street Light, Moonlight, Moonlit Blue, Blue Hour + Lamps). Lists them with when to use each. ' +
      'Ask for one preset (by number or name) or all of them to get the .xmp files.',
    inputSchema: {
      type: 'object',
      properties: {
        preset: { type: 'string', description: 'Number ("02") or name ("Tungsten") of one preset to return with its .xmp.' },
        include_xmp: { type: 'boolean', default: false, description: 'Return the .xmp text for every preset.' },
      },
      additionalProperties: false,
    },
    icons: ICONS,
    annotations: { title: 'Sunbalance Night pack', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

/* ---------- helpers ---------- */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, DELETE',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, Mcp-Protocol-Version',
};
const BASE_HEADERS = { ...CORS, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, 'Content-Type': 'application/json', ...extra } });
const rpcError = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });
class ToolInputError extends Error {}

async function fetchJSON(url, ms = 2500) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'sunbalance-mcp (stuartsingleton.com)' } });
    return r.ok ? await r.json() : null;
  } catch { return null; } finally { clearTimeout(t); }
}

function parseOff(s) { /* "GMT-05:00" → -300 */
  const m = /GMT([+-])(\d{1,2})(?::?(\d{2}))?/.exec(s || ''); if (!m) return 0;
  return (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +(m[3] || 0));
}
function tzOffset(tz, l) { /* minutes east of UTC for wall-clock l in zone tz (same as the lab) */
  let guess = Date.UTC(l.y, l.mo - 1, l.d, l.h, l.mi, l.s), off = 0;
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' });
  for (let i = 0; i < 2; i++) {
    const p = fmt.formatToParts(new Date(guess)).find(x => x.type === 'timeZoneName');
    off = parseOff(p ? p.value : 'GMT');
    guess = Date.UTC(l.y, l.mo - 1, l.d, l.h, l.mi, l.s) - off * 60000;
  }
  return off;
}
async function zoneFor(lat, lon) {
  try { return tzlookup(lat, lon); } catch { return null; }
}

async function resolveInstant(time, lat, lon) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(String(time || '').trim());
  if (!m) throw new ToolInputError('time must be ISO 8601, e.g. 2026-11-24T16:42:00-06:00 or 2026-11-24T16:42 (local at the place).');
  const l = { y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5], s: +(m[6] || 0) };
  if (m[7]) {
    const off = /z/i.test(m[7]) ? 0 : parseOff('GMT' + m[7].replace(/(\d{2})(\d{2})$/, '$1:$2'));
    return { date: new Date(Date.UTC(l.y, l.mo - 1, l.d, l.h, l.mi, l.s) - off * 60000), offMin: off, offSrc: 'given', zone: null };
  }
  const zone = await zoneFor(lat, lon);
  const offMin = zone ? tzOffset(zone, l) : Math.round(lon / 15) * 60;
  return { date: new Date(Date.UTC(l.y, l.mo - 1, l.d, l.h, l.mi, l.s) - offMin * 60000), offMin, offSrc: zone ? 'place' : 'longitude guess', zone };
}

/* Which Sun Pack preset a sun height + light falls in (bands as written in each preset). */
function nearestPreset(elev, light) {
  const byId = id => PACK.find(p => p.id === id);
  if (light === 'shade') return byId('09');
  if (light === 'overcast') return byId(elev < 12 ? '10' : '11');
  if (elev < -3.5) return byId('01');
  if (elev < -1) return byId('02');
  if (elev < 0) return byId('03');
  if (elev < 2.5) return byId('04');
  if (elev < 7) return byId('05');
  if (elev < 17.5) return byId('06');
  if (elev < 35) return byId('07');
  return byId('08');
}

const PHASE = { blue: 'blue hour (sun below the horizon)', golden: 'golden hour', low: 'low sun', day: 'daylight', night: 'night' };
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const alt = v => `\n    <rdf:Alt>\n     <rdf:li xml:lang="x-default">${v}</rdf:li>\n    </rdf:Alt>\n   `;
const uuid = () => crypto.randomUUID().replace(/-/g, '').toUpperCase();
function makeXmp(name, desc, temp, tint, group = 'Sunbalance') {
  const ts = (tint >= 0 ? '+' : '') + tint;
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Adobe XMP Core 7.0-c000 1.000000, 0000/00/00-00:00:00        ">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
   crs:PresetType="Normal" crs:Cluster="" crs:UUID="${uuid()}"
   crs:SupportsAmount="False" crs:SupportsColor="True" crs:SupportsMonochrome="True"
   crs:SupportsHighDynamicRange="True" crs:SupportsNormalDynamicRange="True"
   crs:SupportsSceneReferred="True" crs:SupportsOutputReferred="True"
   crs:RequiresRGBTables="False" crs:CameraModelRestriction=""
   crs:Copyright="Stuart Singleton" crs:ContactInfo="stuartsingleton.com"
   crs:Version="15.0" crs:ProcessVersion="11.0"
   crs:WhiteBalance="Custom" crs:Temperature="${temp}" crs:Tint="${ts}"
   crs:HasSettings="True">
   <crs:Name>${alt(esc(name))}</crs:Name>
   <crs:ShortName>${alt('')}</crs:ShortName>
   <crs:SortName>${alt('')}</crs:SortName>
   <crs:Group>${alt(esc(group))}</crs:Group>
   <crs:Description>${alt(esc(desc))}</crs:Description>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
`;
}
const num = (v, lo, hi, dflt) => {
  if (v === undefined || v === null || v === '') return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw new ToolInputError(`value ${v} is outside ${lo}..${hi}`);
  return n;
};
const xmpResource = (fileName, text) => ({
  type: 'resource',
  resource: { uri: `sunbalance://xmp/${encodeURIComponent(fileName)}`, mimeType: 'application/rdf+xml', text },
});
const packSummary = p => ({ id: p.id, name: p.name, lightroom_temp: p.lightroomTemp, tint: p.tint, light: p.light, modelled_light_k: p.modelledLightK, when_to_use: p.when, file: p.file });

/* ---------- tools ---------- */
async function resolvePlace(a) {
  let lat = a.latitude, lon = a.longitude, placeName = null;
  if ((lat === undefined) !== (lon === undefined)) throw new ToolInputError('Give both latitude and longitude, or a place name.');
  if (lat === undefined) {
    if (!a.place) throw new ToolInputError('Give latitude and longitude, or a place name.');
    const g = await fetchJSON('https://photon.komoot.io/api/?limit=1&lang=en&q=' + encodeURIComponent(String(a.place).slice(0, 200)));
    const f = g && g.features && g.features[0];
    if (!f) throw new ToolInputError(`Could not find "${a.place}". Try latitude and longitude.`);
    [lon, lat] = f.geometry.coordinates;
    const pr = f.properties || {};
    placeName = [pr.name, pr.city !== pr.name ? pr.city : null, pr.state, pr.country].filter(Boolean).join(', ');
  }
  lat = num(lat, -90, 90); lon = num(lon, -180, 180);
  let alt = a.altitude_m, altSrc = 'given';
  if (alt === undefined || alt === null) {
    const e = await fetchJSON(`https://api.open-meteo.com/v1/elevation?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`);
    const v = e && Array.isArray(e.elevation) ? e.elevation[0] : null;
    if (Number.isFinite(v)) { alt = Math.max(0, v); altSrc = 'looked up'; } else { alt = 150; altSrc = 'default (lookup failed)'; }
  }
  alt = num(alt, -500, 9000);
  return { lat, lon, placeName, alt, altSrc };
}
const offText = m => `UTC${m >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(m) / 60)).padStart(2, '0')}:${String(Math.abs(m) % 60).padStart(2, '0')}`;

async function sunWhiteBalance(a) {
  const light = a.light || 'sun';
  if (!['sun', 'shade', 'overcast'].includes(light)) throw new ToolInputError('light must be sun, shade or overcast.');
  const haze = num(a.haze, 0, 1, 0.3), corr = num(a.neutral, 0, 1, 0.7);
  const tint = Math.round(num(a.tint, -150, 150, 0));
  const { lat, lon, placeName, alt, altSrc } = await resolvePlace(a);

  if (a.time === undefined || a.time === null || String(a.time).trim() === '')
    throw new ToolInputError('Missing required argument: time (capture time, ISO 8601, e.g. 2026-11-24T16:42 local at the place, or 2026-11-24T16:42:00-06:00).');
  const t = await resolveInstant(a.time, lat, lon);
  const p = S.sunPosition(t.date, lat, lon);
  const sc = S.sceneKelvin(p.elevation, alt, haze, light);
  const elev = +p.elevation.toFixed(1), az = Math.round(p.azimuth);
  const offTxt = offText(t.offMin);

  if (!sc.kelvin) {
    const m = S.moonPosition(t.date, lat, lon), mUp = m.elevation > 0 && m.illumination >= 0.15;
    const text = `The sun was ${Math.abs(elev)}° below the horizon (${offTxt}), past blue hour, so there is no daylight to balance to. ` +
      (mUp ? `The moon was up (${m.elevation.toFixed(0)}°, ${S.moonPhaseName(m.phase)}, ${Math.round(m.illumination * 100)}% lit). ` : 'The moon was down or too thin to light much. ') +
      'Use night_white_balance with the light that lit the subject (moon, tungsten, LED, sodium street light, mixed…).';
    return { content: [{ type: 'text', text }], structuredContent: {
      phase: 'night', sun: { elevation_deg: elev, azimuth_deg: az }, kelvin: null,
      moon: { elevation_deg: +m.elevation.toFixed(1), illumination: +m.illumination.toFixed(2), phase: S.moonPhaseName(m.phase) },
      next: 'night_white_balance' } };
  }
  const lightK = Math.round(sc.kelvin);
  const wb = Math.round((5500 + corr * (sc.kelvin - 5500)) / 50) * 50;
  const near = nearestPreset(p.elevation, light);
  const mood = Math.round((1 - corr) * 100);
  const name = `Sunbalance ${wb}K ${tint >= 0 ? '+' : ''}${tint}`;
  const desc = `Sun ${elev}° up, ${light}. Light ≈ ${lightK}K (haze ${haze}, ${Math.round(alt)} m); Lightroom temp = 5500 + ${corr}·(light − 5500), keeping ${mood}% of the mood. Raw files only for true Kelvin. ${SITE.replace('https://', '')}`;
  const xmp = a.include_xmp === false ? null : makeXmp(name, desc, wb, tint);

  const loc = new Date(t.date.getTime() + t.offMin * 60000).toISOString().slice(0, 16).replace('T', ' ');
  const lines = [
    'Kelvin here is exact for raw files (RAF, DNG, CR2...). On JPEG/HEIC, Lightroom\'s temperature slider is relative, so use these numbers as a direction (warmer or cooler), not a value.',
    `Sun ${elev >= 0 ? elev + '° above' : Math.abs(elev) + '° below'} the horizon, azimuth ${az}° (${PHASE[sc.phase] || sc.phase}).`,
    `Light on the subject (${light}): about ${lightK}K.`,
    `Lightroom white balance: Temp ${wb}, Tint ${tint >= 0 ? '+' : ''}${tint}.`,
    corr < 1
      ? `Why ${wb} and not ${lightK}: Temp ${lightK} would make the light fully neutral and Daylight (5500) would keep all of its colour. Sunbalance sits ${Math.round(corr * 100)}% of the way to neutral by default, so ${mood}% of the light's mood stays. Set neutral to 1 for a fully neutral balance.`
      : 'Set fully neutral (neutral = 1).',
    `Nearest Sun Pack preset: ${near.id} ${near.name} (${near.lightroomTemp}K).`,
    `Time read as ${loc} local${t.zone ? ' (' + t.zone + ')' : ''}, ${offTxt} (${t.offSrc}), which is ${t.date.toISOString().slice(0, 16).replace('T', ' ')} UTC. Altitude ${Math.round(alt)} m (${altSrc}).${placeName ? ' Place: ' + placeName + '.' : ''}`,
  ];
  if (xmp) lines.push('Save the .xmp below into Lightroom\'s presets (File > Import Develop Profiles and Presets) and apply it.');
  const content = [{ type: 'text', text: lines.join('\n') }];
  if (xmp) content.push(xmpResource(`${name}.xmp`, xmp));
  return {
    content,
    structuredContent: {
      phase: sc.phase,
      sun: { elevation_deg: elev, azimuth_deg: az },
      light, modelled_light_k: lightK,
      lightroom: { temperature: wb, tint, neutral: corr },
      nearest_sun_pack_preset: { id: near.id, name: near.name, lightroom_temp: near.lightroomTemp },
      time_utc: t.date.toISOString(), utc_offset_min: t.offMin, utc_offset_source: t.offSrc,
      altitude_m: Math.round(alt), altitude_source: altSrc,
      ...(placeName ? { place: placeName } : {}),
      ...(xmp ? { xmp_file_name: `${name}.xmp`, xmp } : {}),
      lab: SITE,
    },
  };
}

function sunPack(a) {
  let list = PACK;
  if (a.preset) {
    const q = String(a.preset).trim().toLowerCase().replace(/^0?(\d)$/, '0$1');
    const hit = PACK.find(p => p.id === q || p.name.toLowerCase() === q) || PACK.find(p => p.name.toLowerCase().includes(q));
    if (!hit) throw new ToolInputError(`No preset "${a.preset}". Use 01–11 or a name like "Golden Hour".`);
    list = [hit];
  }
  const withXmp = !!a.preset || a.include_xmp === true;
  const text = (a.preset ? '' : 'Sunbalance Pack: 11 free white balance presets from the sun model (Nashville defaults: 150 m, haze 0.3, 70% toward neutral, tint 0). Group "Sunbalance" in Lightroom.\n') +
    list.map(p => `${p.id} ${p.name}: Temp ${p.lightroomTemp}. ${p.when}.`).join('\n') +
    '\nKelvin is exact on raw files only.' +
    (withXmp ? '' : '\nAsk for one preset by number or name, or set include_xmp to get the .xmp files. For a specific photo, sun_white_balance gives an exact value from its time and place.');
  const content = [{ type: 'text', text }];
  if (withXmp) list.forEach(p => content.push(xmpResource(p.file, p.xmp)));
  return {
    content,
    structuredContent: {
      pack: 'Sunbalance', count: list.length,
      presets: list.map(p => (withXmp ? { ...packSummary(p), xmp: p.xmp } : packSummary(p))),
      lab: SITE,
    },
  };
}

const LAMP_IDS = Object.keys(S.LAMPS);
const nightById = id => NIGHT.find(p => p.source === id);
async function nightWhiteBalance(a) {
  const source = a.source;
  if (!['moon', 'candle', 'tungsten', 'warm_led', 'cool_led', 'fluorescent', 'sodium', 'led_street', 'mixed'].includes(source)) throw new ToolInputError(`source must be one of: moon, ${LAMP_IDS.join(', ')}, mixed.`);
  const corr = num(a.neutral, 0, 1, S.nightNeutral(source)), haze = num(a.haze, 0, 1, 0.3);
  const hasWhen = a.time !== undefined && String(a.time).trim() !== '';
  const hasPlace = a.latitude !== undefined || a.longitude !== undefined || !!a.place;
  if (source === 'moon' && !(hasWhen && hasPlace)) throw new ToolInputError('For moon, give the capture time and a place (latitude/longitude or a place name) so the moon height and phase can be worked out. Without them, night_pack preset 08 Moonlight is a good start.');
  let where = null, t = null;
  if (hasWhen && hasPlace) { where = await resolvePlace(a); t = await resolveInstant(a.time, where.lat, where.lon); }
  else if (hasWhen !== hasPlace && source === 'mixed') throw new ToolInputError('For mixed, give both a time and a place, or neither (then a blue-hour sky is assumed).');

  const lines = ['Kelvin here is exact for raw files (RAF, DNG, CR2...). On JPEG/HEIC use it as a direction, not a value.'];
  const extra = {};
  let lightK, baseTint, near, label;
  if (source === 'moon') {
    const m = S.moonPosition(t.date, where.lat, where.lon), sun = S.sunPosition(t.date, where.lat, where.lon);
    const me = +m.elevation.toFixed(1), illum = Math.round(m.illumination * 100), ph = S.moonPhaseName(m.phase);
    extra.moon = { elevation_deg: me, azimuth_deg: Math.round(m.azimuth), illumination: +m.illumination.toFixed(2), phase: ph };
    extra.sun = { elevation_deg: +sun.elevation.toFixed(1) };
    if (sun.elevation > -6) lines.push(`Note: the sun was only ${Math.abs(sun.elevation).toFixed(1)}° ${sun.elevation >= 0 ? 'up' : 'down'}, so daylight or twilight outshines the moon. sun_white_balance fits better.`);
    if (m.elevation <= 0 || m.illumination < 0.15) {
      const why = m.elevation <= 0 ? `the moon was ${Math.abs(me)}° below the horizon` : `the moon was a ${ph}, only ${illum}% lit`;
      return { content: [{ type: 'text', text: `No moonlight to balance to: ${why}. Something else lit this photo; try a lamp source or mixed.` }],
        structuredContent: { source, kelvin: null, ...extra } };
    }
    lightK = Math.round(S.moonlightK(m.elevation, where.alt, haze)); baseTint = 0; near = nightById('moon'); label = 'Moonlight';
    lines.push(`Moon ${me}° up, azimuth ${Math.round(m.azimuth)}°, ${ph} (${illum}% lit).`,
      `Moonlight is sunlight bounced off grey-brown rock, so it is warmer than daylight: about ${lightK}K here${me < 15 ? ' (low moon, reddened by the air)' : ''}. ` +
      `Our eyes see moonlit scenes as blue only because night vision loses colour; for that look use night_pack 09 Moonlit Blue (Temp ${nightById('moon_blue').lightroomTemp}).`);
    if (illum < 50) lines.push(`At ${illum}% the moon is faint; street lights or sky glow may matter more than it does.`);
  } else if (source === 'mixed') {
    const lamp = a.lamp || 'tungsten';
    if (!LAMP_IDS.includes(lamp)) throw new ToolInputError(`lamp must be one of: ${LAMP_IDS.join(', ')}.`);
    let skyK = 9000, skyTxt = 'a blue-hour sky (about 9000K, no time and place given)';
    if (t) {
      const sun = S.sunPosition(t.date, where.lat, where.lon), sc = S.sceneKelvin(sun.elevation, where.alt, 0.3, 'sun');
      extra.sun = { elevation_deg: +sun.elevation.toFixed(1) };
      if (sc.kelvin && sun.elevation > -1) skyK = Math.round(sc.kelvin), skyTxt = `daylight with the sun ${sun.elevation.toFixed(1)}° up (about ${skyK}K)`;
      else if (sc.kelvin) skyK = Math.round(sc.kelvin), skyTxt = `the blue-hour sky with the sun ${Math.abs(sun.elevation).toFixed(1)}° down (about ${skyK}K)`;
      else skyTxt = `a night sky with the sun ${Math.abs(sun.elevation).toFixed(1)}° down (taken as about 6500K, since city sky glow is lit by the lamps too)`, skyK = 6500;
      if (sun.elevation > 6) lines.push('Note: the sun was well up, so sun_white_balance fits daylight better; this mixes daylight with the lamp.');
    }
    const L = S.LAMPS[lamp];
    lightK = Math.round(S.mixK(skyK, L.k)); baseTint = S.MIX_TINT; near = nightById('mixed'); label = `Sky + ${L.name}`;
    extra.mix = { sky_k: skyK, lamp, lamp_k: L.k };
    lines.push(`Mixed light: ${skyTxt} and ${L.name.toLowerCase()} (${L.k}K). Sunbalance meets them in the middle (in mired), about ${lightK}K, so the sky stays blue and the lamps stay warm.`,
      'If one light lights the subject (a face by a window), pick that one instead.');
  } else {
    const L = S.LAMPS[source];
    lightK = L.k; baseTint = L.tint; near = nightById(source); label = L.name;
    lines.push(`${L.name}: about ${L.k}K${L.tint ? `, and it sits on the green side, so tint +${L.tint} takes that out` : ''}. ${L.when}.`);
    if (source === 'sodium') lines.push('Sodium light is nearly one colour, so no white balance makes it fully neutral; this takes it from orange to amber.');
  }
  const tint = a.tint !== undefined ? Math.round(num(a.tint, -150, 150)) : baseTint;
  const wb = Math.max(2000, Math.round((5500 + corr * (lightK - 5500)) / 50) * 50);
  const mood = Math.round((1 - corr) * 100);
  lines.push(`Lightroom white balance: Temp ${wb}, Tint ${tint >= 0 ? '+' : ''}${tint}.`,
    corr < 1 ? `Why ${wb} and not ${lightK}: it sits ${Math.round(corr * 100)}% of the way to neutral, so ${mood}% of the light's mood stays. Set neutral to 1 for fully neutral.` : 'Set fully neutral (neutral = 1).',
    `Nearest Sunbalance Night preset: ${near.id} ${near.name} (Temp ${near.lightroomTemp}).`);
  if (t) lines.push(`Time read as ${new Date(t.date.getTime() + t.offMin * 60000).toISOString().slice(0, 16).replace('T', ' ')} local, ${offText(t.offMin)} (${t.offSrc}).${where.placeName ? ' Place: ' + where.placeName + '.' : ''}`);
  const name = `${NIGHT_GROUP} ${wb}K ${tint >= 0 ? '+' : ''}${tint}`;
  const desc = `${label}. Light ≈ ${lightK}K; Lightroom temp = 5500 + ${corr}·(light − 5500), keeping ${mood}% of the mood. Raw files only for true Kelvin. ${SITE.replace('https://', '')}`;
  const xmp = a.include_xmp === false ? null : makeXmp(name, desc, wb, tint, NIGHT_GROUP);
  if (xmp) lines.push('Save the .xmp below into Lightroom\'s presets (File > Import Develop Profiles and Presets) and apply it.');
  const content = [{ type: 'text', text: lines.join('\n') }];
  if (xmp) content.push(xmpResource(`${name}.xmp`, xmp));
  return { content, structuredContent: {
    source, light_k: lightK, lightroom: { temperature: wb, tint, neutral: corr },
    nearest_night_preset: { id: near.id, name: near.name, lightroom_temp: near.lightroomTemp, tint: near.tint },
    ...extra, ...(t ? { time_utc: t.date.toISOString() } : {}),
    ...(xmp ? { xmp_file_name: `${name}.xmp`, xmp } : {}), lab: SITE } };
}

function nightPack(a) {
  let list = NIGHT;
  if (a.preset) {
    const q = String(a.preset).trim().toLowerCase().replace(/^0?(\d)$/, '0$1');
    const hit = NIGHT.find(p => p.id === q || p.name.toLowerCase() === q) || NIGHT.find(p => p.name.toLowerCase().includes(q));
    if (!hit) throw new ToolInputError(`No preset "${a.preset}". Use 01–${NIGHT.length} or a name like "Tungsten".`);
    list = [hit];
  }
  const withXmp = !!a.preset || a.include_xmp === true;
  const text = (a.preset ? '' : `${NIGHT_GROUP}: ${NIGHT.length} free white balance presets for after dark (set to neutral for each light, except sodium and Candlelight, which keep some glow, and Moonlit Blue, which is cool on purpose; tint takes out green). Group "${NIGHT_GROUP}" in Lightroom.\n`) +
    list.map(p => `${p.id} ${p.name}: Temp ${p.lightroomTemp}, Tint ${p.tint >= 0 ? '+' : ''}${p.tint}. ${p.when}.`).join('\n') +
    '\nKelvin is exact on raw files only.' +
    (withXmp ? '' : '\nAsk for one preset by number or name, or set include_xmp to get the .xmp files. For the moon on a given night, night_white_balance works it out from time and place.');
  const content = [{ type: 'text', text }];
  if (withXmp) list.forEach(p => content.push(xmpResource(p.file, p.xmp)));
  const sum = p => ({ id: p.id, name: p.name, source: p.source, lightroom_temp: p.lightroomTemp, tint: p.tint, light_k: p.lightK, when_to_use: p.when, file: p.file });
  return { content, structuredContent: { pack: NIGHT_GROUP, count: list.length,
    presets: list.map(p => (withXmp ? { ...sum(p), xmp: p.xmp } : sum(p))), lab: SITE } };
}

/* ---------- JSON-RPC ---------- */
async function handleOne(msg, note) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg && msg.id, -32600, 'Invalid Request');
  const isNote = msg.id === undefined || msg.id === null;
  const { id, method, params = {} } = msg;
  if (isNote) return null; // notifications/initialized, notifications/cancelled …
  switch (method) {
    case 'initialize': {
      const asked = params.protocolVersion;
      note('connect', { client: clientName(params) });
      return { jsonrpc: '2.0', id, result: {
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER, instructions: INSTRUCTIONS,
      } };
    }
    case 'ping': return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list': return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
    case 'tools/call': {
      const args = params.arguments || {};
      try {
        const tool = TOOLS.find(t => t.name === params.name);
        if (tool) {
          const known = Object.keys(tool.inputSchema.properties || {});
          const unknown = Object.keys(args).filter(k => !known.includes(k));
          if (unknown.length) {
            const hint = unknown.map(k => /date|when|timestamp/i.test(k) && known.includes('time') ? `"${k}" (did you mean "time"?)` : `"${k}"`).join(', ');
            throw new ToolInputError(`Unknown argument${unknown.length > 1 ? 's' : ''}: ${hint}. Accepted: ${known.join(', ')}.`);
          }
          note(tool.name);
        }
        if (params.name === 'sun_white_balance') return { jsonrpc: '2.0', id, result: await sunWhiteBalance(args) };
        if (params.name === 'sun_pack') return { jsonrpc: '2.0', id, result: sunPack(args) };
        if (params.name === 'night_white_balance') return { jsonrpc: '2.0', id, result: await nightWhiteBalance(args) };
        if (params.name === 'night_pack') return { jsonrpc: '2.0', id, result: nightPack(args) };
        return rpcError(id, -32602, `Unknown tool: ${params.name}`);
      } catch (e) {
        const text = e instanceof ToolInputError ? e.message : 'Something went wrong working that out. Try again, or use the lab at ' + SITE;
        return { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text }] } };
      }
    }
    case 'resources/list': return { jsonrpc: '2.0', id, result: { resources: [] } };
    case 'prompts/list': return { jsonrpc: '2.0', id, result: { prompts: [] } };
    default: return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

export default async function handler(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: BASE_HEADERS });
  if (req.method === 'GET') {
    const accept = req.headers.get('accept') || '';
    if (accept.includes('text/event-stream')) return new Response('This server does not open an SSE stream.', { status: 405, headers: { ...BASE_HEADERS, Allow: 'POST' } });
    return json({ server: SERVER, transport: 'streamable-http (POST JSON-RPC)', tools: TOOLS.map(t => t.name), lab: SITE });
  }
  if (req.method === 'DELETE') return new Response(null, { status: 405, headers: { ...BASE_HEADERS, Allow: 'POST' } });
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { ...BASE_HEADERS, Allow: 'POST, GET' } });

  const raw = await req.text();
  if (raw.length > 64 * 1024) return json(rpcError(null, -32600, 'Request too large'), 413);
  const note = mcpLogger(req, 'sunbalance');
  let body;
  try { body = JSON.parse(raw); } catch { return json(rpcError(null, -32700, 'Parse error'), 400); }

  if (Array.isArray(body)) {
    if (!body.length) return json(rpcError(null, -32600, 'Invalid Request'), 400);
    const out = (await Promise.all(body.slice(0, 20).map(m => handleOne(m, note)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202, headers: BASE_HEADERS });
  }
  const out = await handleOne(body, note);
  return out ? json(out) : new Response(null, { status: 202, headers: BASE_HEADERS });
}
