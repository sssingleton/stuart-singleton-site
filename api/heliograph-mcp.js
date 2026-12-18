// /mcp/sunbalance (and the original /mcp/heliograph, kept working): Sunbalance, the Heliograph lab's engine as an MCP server (Streamable HTTP, stateless JSON-RPC).
// Quiet free beta per Decision 325: two tools, sun_white_balance and sun_pack. No paid tiers,
// no Triad pack, no upsell copy here until Stuart launches the paid pack.
// Same maths as the lab (labs/heliograph/core.js, wrapped by tools/heliograph-mcp/build.js).
// Privacy: coordinates are used for the calculation only. Nothing is logged or stored, and the
// .xmp it returns carries the sun height and Kelvin, not the place.
import S from './_lib/heliograph-core.js';
import PACK from './_lib/heliograph-sun-pack.js';
import tzlookup from './_lib/tz-lookup.js';

export const config = { runtime: 'edge' };

const ICONS = [
  { src: 'https://stuartsingleton.com/labs/heliograph/icon.svg', mimeType: 'image/svg+xml', sizes: ['any'] },
  { src: 'https://stuartsingleton.com/labs/heliograph/icon.png', mimeType: 'image/png', sizes: ['512x512'] },
];
const SERVER = {
  name: 'sunbalance', title: 'Sunbalance by Stuart Singleton', version: '0.2.0',
  websiteUrl: 'https://stuartsingleton.com/heliograph', icons: ICONS,
};
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SITE = 'https://stuartsingleton.com/heliograph';
const INSTRUCTIONS =
  'Sunbalance gives a photo a white balance from the sun. Get the light right first, then the look. ' +
  'Use sun_white_balance when you know when and where a photo was taken (EXIF time + GPS, or a place name): ' +
  'it returns the sun height, the modelled colour temperature of the light and a Lightroom/Camera Raw .xmp preset. ' +
  'Use sun_pack for the 11 ready-made Heliograph Sun presets (blue hour to high sun, shade, overcast) when there is no time or place. ' +
  'Kelvin values are true only for raw files; on JPEG/HEIC treat them as a relative shift. Built by Nashville photographer Stuart Singleton.';

const TOOLS = [
  {
    name: 'sun_white_balance',
    title: 'Sun white balance',
    description:
      'Work out the white balance for a photo from when and where it was taken. Give the capture time and a place ' +
      '(latitude/longitude, or a place name). Returns how high the sun was, the modelled colour temperature of the light, ' +
      'a Lightroom temperature and a ready-to-import .xmp preset, plus the nearest Heliograph Sun Pack preset. ' +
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
    title: 'Heliograph Sun Pack',
    description:
      'The free Heliograph Sun Pack: 11 Lightroom/Camera Raw white balance presets built from the sun model, one per kind of daylight ' +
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
    annotations: { title: 'Heliograph Sun Pack', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'heliograph-mcp (stuartsingleton.com)' } });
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
function makeXmp(name, desc, temp, tint) {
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
   <crs:Group>${alt('Heliograph')}</crs:Group>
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
  resource: { uri: `heliograph://xmp/${encodeURIComponent(fileName)}`, mimeType: 'application/rdf+xml', text },
});
const packSummary = p => ({ id: p.id, name: p.name, lightroom_temp: p.lightroomTemp, tint: p.tint, light: p.light, modelled_light_k: p.modelledLightK, when_to_use: p.when, file: p.file });

/* ---------- tools ---------- */
async function sunWhiteBalance(a) {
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
  const light = a.light || 'sun';
  if (!['sun', 'shade', 'overcast'].includes(light)) throw new ToolInputError('light must be sun, shade or overcast.');
  const haze = num(a.haze, 0, 1, 0.3), corr = num(a.neutral, 0, 1, 0.7);
  const tint = Math.round(num(a.tint, -150, 150, 0));

  let alt = a.altitude_m, altSrc = 'given';
  if (alt === undefined || alt === null) {
    const e = await fetchJSON(`https://api.open-meteo.com/v1/elevation?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`);
    const v = e && Array.isArray(e.elevation) ? e.elevation[0] : null;
    if (Number.isFinite(v)) { alt = Math.max(0, v); altSrc = 'looked up'; } else { alt = 150; altSrc = 'default (lookup failed)'; }
  }
  alt = num(alt, -500, 9000);

  if (a.time === undefined || a.time === null || String(a.time).trim() === '')
    throw new ToolInputError('Missing required argument: time (capture time, ISO 8601, e.g. 2026-11-24T16:42 local at the place, or 2026-11-24T16:42:00-06:00).');
  const t = await resolveInstant(a.time, lat, lon);
  const p = S.sunPosition(t.date, lat, lon);
  const sc = S.sceneKelvin(p.elevation, alt, haze, light);
  const elev = +p.elevation.toFixed(1), az = Math.round(p.azimuth);
  const offTxt = `UTC${t.offMin >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(t.offMin) / 60)).padStart(2, '0')}:${String(Math.abs(t.offMin) % 60).padStart(2, '0')}`;

  if (!sc.kelvin) {
    const text = `The sun was ${Math.abs(elev)}° below the horizon (${offTxt}), darker than blue hour, so there is no daylight to balance to. ` +
      'Set white balance by eye or from a grey card; artificial light will dominate.';
    return { content: [{ type: 'text', text }], structuredContent: { phase: 'night', sun: { elevation_deg: elev, azimuth_deg: az }, kelvin: null } };
  }
  const lightK = Math.round(sc.kelvin);
  const wb = Math.round((5500 + corr * (sc.kelvin - 5500)) / 50) * 50;
  const near = nearestPreset(p.elevation, light);
  const mood = Math.round((1 - corr) * 100);
  const name = `Heliograph ${wb}K ${tint >= 0 ? '+' : ''}${tint}`;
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
  const text = (a.preset ? '' : 'Heliograph Sun Pack: 11 free white balance presets from the sun model (Nashville defaults: 150 m, haze 0.3, 70% toward neutral, tint 0). Group "Heliograph Sun" in Lightroom.\n') +
    list.map(p => `${p.id} ${p.name}: Temp ${p.lightroomTemp}. ${p.when}.`).join('\n') +
    '\nKelvin is exact on raw files only.' +
    (withXmp ? '' : '\nAsk for one preset by number or name, or set include_xmp to get the .xmp files. For a specific photo, sun_white_balance gives an exact value from its time and place.');
  const content = [{ type: 'text', text }];
  if (withXmp) list.forEach(p => content.push(xmpResource(p.file, p.xmp)));
  return {
    content,
    structuredContent: {
      pack: 'Heliograph Sun', count: list.length,
      presets: list.map(p => (withXmp ? { ...packSummary(p), xmp: p.xmp } : packSummary(p))),
      lab: SITE,
    },
  };
}

/* ---------- JSON-RPC ---------- */
async function handleOne(msg) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg && msg.id, -32600, 'Invalid Request');
  const isNote = msg.id === undefined || msg.id === null;
  const { id, method, params = {} } = msg;
  if (isNote) return null; // notifications/initialized, notifications/cancelled …
  switch (method) {
    case 'initialize': {
      const asked = params.protocolVersion;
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
        }
        if (params.name === 'sun_white_balance') return { jsonrpc: '2.0', id, result: await sunWhiteBalance(args) };
        if (params.name === 'sun_pack') return { jsonrpc: '2.0', id, result: sunPack(args) };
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
  let body;
  try { body = JSON.parse(raw); } catch { return json(rpcError(null, -32700, 'Parse error'), 400); }

  if (Array.isArray(body)) {
    if (!body.length) return json(rpcError(null, -32600, 'Invalid Request'), 400);
    const out = (await Promise.all(body.slice(0, 20).map(handleOne))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202, headers: BASE_HEADERS });
  }
  const out = await handleOne(body);
  return out ? json(out) : new Response(null, { status: 202, headers: BASE_HEADERS });
}
