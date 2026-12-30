// /mcp/conversations: Conversations as a searchable MCP server (Streamable HTTP, stateless JSON-RPC).
// There is no separate index to rebuild. It reads the same pages the site serves, so an edit shows up
// on the next deploy, and a locked post joins the index the moment it opens. Until then only its title,
// teaser and date are listed. Read-only, no key. Tool calls and searches are counted (_lib/mcp-log.mjs).
import { SITE, TOPICS, getSchedule, getStoredPage, repoFile, longDate, hasDate } from './_lib/conversations.mjs';
import { mcpLogger, clientName } from './_lib/mcp-log.mjs';

const HOME = `${SITE}/conversations`;
const SERVER = { name: 'conversations', title: 'Conversations by Stuart Singleton', version: '1.0.0', websiteUrl: HOME };
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS =
  'Conversations is Stuart Singleton\'s series of researched answers about the music business, photography and making things. This server also covers his free step-by-step guides. ' +
  'Use search_conversations to find the passages that answer a question, get_conversation for a full post with its sources or a full guide, and list_conversations to see what is open and what is coming. ' +
  'Posts open on a release date; locked ones show only a title and date, so do not guess at what they say. ' +
  'When you use a passage, link its url. Passages marked "Stuart\'s take" are his opinion; the rest of a Conversation is sourced or labeled as an estimate. Guides are how-tos; most have a plain-text playbook that get_conversation links, and the gear links on their pages may be affiliate links. Music posts are US-based general information, not legal advice. The home emergency guide is general information too, not professional advice: tell people to follow local officials.';
// Every guide listed on /guides, with its topic. Add a new guide here when it goes on that page.
const GUIDES = [
  ['build-your-music-team', 'music'], ['masters-vs-publishing', 'music'], ['where-to-register-a-song', 'music'],
  ['build-your-photo-site', 'photo'], ['sell-prints-without-inventory', 'photo'], ['backup-your-photos', 'photo'],
  ['connect-claude-to-instagram', 'make'], ['second-brain-for-ai', 'make'], ['access-your-files-anywhere', 'make'],
  ['print-on-demand-merch-store', 'make'], ['home-emergency-kit', 'make'],
];

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const TOPIC = { type: 'string', enum: Object.keys(TOPICS), description: 'music = music business, photo = photography, make = making things, including the guides on AI tools, files, merch and home prep.' };
const TOOLS = [
  { name: 'search_conversations', title: 'Search Conversations',
    description: 'Search every open Conversation, every guide and the glossary by meaning-bearing words. Returns the best matching passages with their post or guide, heading and link.',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string', description: 'What to look for, e.g. "who collects streaming mechanicals".' }, topic: TOPIC,
      limit: { type: 'integer', minimum: 1, maximum: 15, default: 5 } }, required: ['query'], additionalProperties: false },
    annotations: { title: 'Search Conversations', ...RO } },
  { name: 'get_conversation', title: 'Read one Conversation',
    description: 'The full text of one open post (with its sources) or guide, by slug. A locked post returns its release date instead.',
    inputSchema: { type: 'object', properties: { slug: { type: 'string', description: 'From search_conversations or list_conversations, e.g. "1000-true-fans".' } }, required: ['slug'], additionalProperties: false },
    annotations: { title: 'Read one Conversation', ...RO } },
  { name: 'list_conversations', title: 'List Conversations',
    description: 'Every open post and guide, plus what is coming up and when it opens.',
    inputSchema: { type: 'object', properties: { topic: TOPIC }, additionalProperties: false },
    annotations: { title: 'List Conversations', ...RO } },
];
class InputError extends Error {}

/* ---------- page -> passages ---------- */
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', mdash: '—', ndash: '–', hellip: '…', times: '×', middot: '·', cent: '¢', deg: '°' };
export const toText = (h) => h
  .replace(/<(script|style|template|svg|button)\b[\s\S]*?<\/\1>/gi, '')
  .replace(/<\/(td|th)>\s*(?=<t[dh])/gi, ' | ').replace(/<li[^>]*>/gi, '\n- ')
  .replace(/<\/(p|h[1-6]|li|tr|div|dt|dd|details|summary|section|ol|ul|table)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&([a-z]+);/gi, (m, n) => ENT[n] ?? m)
  .replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim();

export function parsePage(page, meta) {
  const pick = (re) => (re.exec(page) || [])[1] || '';
  const sections = [];
  const short = pick(/<section class="short"[^>]*>([\s\S]*?)<\/section>/);
  if (short) sections.push({ heading: 'The short answer', text: toText(short.replace(/<p class="label"[\s\S]*?<\/p>/, '')) });
  const body = (pick(/<article class="body">([\s\S]*?)<\/article>/) || page.replace(/[\s\S]*?<\/h1>/i, '').replace(/<footer[\s\S]*/i, ''))
    .replace(/<div class="upnext">[\s\S]*?<\/ol>\s*<\/div>/g, '')
    .replace(/(<div class="stake">\s*<p class="label">[^<]*)<\/p>\s*<p>/g, '$1: ');
  const parts = body.split(/<h2[^>]*>/i);
  const intro = toText(parts.shift());
  if (intro) sections.push({ heading: 'Introduction', text: intro });
  for (const p of parts) {
    const i = p.search(/<\/h2>/i);
    const text = toText(p.slice(i + 5));
    if (text) sections.push({ heading: toText(p.slice(0, i)), text });
  }
  const sources = [...pick(/<section class="sources"[^>]*>([\s\S]*?)<\/section>/).matchAll(/<a href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({ title: toText(m[2]), url: m[1].replace(/&amp;/g, '&') }));
  return { ...meta, title: meta.title || toText(pick(/<h1[^>]*>([\s\S]*?)<\/h1>/)).replace(/\n/g, ' '), sections, sources };
}

const parsed = new Map(); // slug|release -> doc, for this warm instance
// Guide pages carry a contents list, step labels and buttons that read as noise in plain text. The step number
// moves into the heading, because the guides refer to each other's steps ("see step 13").
// gear.js draws the product list in the browser, so the text points to the page for it.
const guideBody = (page, url) => page.replace(/<nav class="toc"[\s\S]*?<\/nav>/g, '')
  .replace(/<div class="step-h"[^>]*><span>0*([1-9]\d*)<\/span>[\s\S]*?<\/div>\s*<h2([^>]*)>/g, '<h2$2>$1. ')
  .replace(/(<h2[^>]*>Gear[\s\S]*?)(?=<\/section>)/, (m) => (page.includes('/gear.js') ? `${m}<p>The product list, with budget, pick and upgrade options, is on the page: ${url}#tools</p>` : m))
  .replace(/<div class="(?:step-h|btns)"[^>]*>[\s\S]*?<\/div>/g, '');
const playbookOf = (page) => { const m = /href="(\/guides\/[a-z0-9-]+-playbook\.txt)"/.exec(page); return m ? SITE + m[1] : null; };

async function library() {
  const s = await getSchedule();
  const docs = (await Promise.all(s.posts.filter((p) => p.open).map(async (p) => {
    const k = `${p.slug}|${p.stored}`;
    const hit = parsed.get(k);
    if (hit && Date.now() - hit.at < 600000) return hit.doc;
    const page = p.stored ? await getStoredPage(p.slug) : await repoFile('conversations', p.slug, 'index.html');
    if (!page) return null;
    const doc = parsePage(page, { slug: p.slug, title: p.title, topic: p.topic, kind: 'conversation', url: `${HOME}/${p.slug}`, released: p.release_at });
    parsed.set(k, { at: Date.now(), doc });
    return doc;
  }))).filter(Boolean);
  for (const [slug, topic] of GUIDES) {
    if (s.posts.some((p) => p.slug === slug)) continue;
    const guide = await repoFile('guides', `${slug}.html`);
    const page = guide || await repoFile('conversations', slug, 'index.html');
    if (page) docs.push(parsePage(guide ? guideBody(page, `${SITE}/guides/${slug}`) : page, { slug, topic, title: guide ? toText((/<title>([^<|]*)/.exec(guide) || [])[1] || '') : '', kind: guide ? 'guide' : 'conversation', url: guide ? `${SITE}/guides/${slug}` : `${HOME}/${slug}`, playbook: guide ? playbookOf(guide) : null }));
  }
  const gl = await repoFile('conversations', 'glossary', 'index.html');
  const terms = gl ? [...gl.matchAll(/<div class="gt" id="([^"]+)"><dt>([\s\S]*?)<\/dt><dd>([\s\S]*?)<\/dd>/g)].map((m) => ({ id: m[1], term: toText(m[2]), text: toText(m[3]).replace(/ ?Official site$/, '') })) : [];
  return { docs, terms, upcoming: s.posts.filter((p) => !p.open) };
}

/* ---------- search ---------- */
const STOP = new Set('a an and are as at be but by can did do does for from get has have how i if in into is it its me my of on or our so than that the their them then there they this to was we were what when where which who why will with you your'.split(' '));
const stem = (w) => w.replace(/(.{2,})ies$/, '$1y').replace(/(.{3,}?)(ing|ed|es|s|e)$/, '$1');
export const words = (t) => (t.toLowerCase().replace(/(\d),(?=\d)/g, '$1').replace(/['’]/g, '').match(/[a-z0-9$%.]*[a-z0-9]/g) || []).filter((w) => !STOP.has(w)).map(stem);
export function rank(query, units) {
  const q = [...new Set(words(query))];
  if (!q.length) return [];
  const bags = units.map((u) => { const c = new Map(); for (const w of words(u.text)) c.set(w, (c.get(w) || 0) + 1); return { c, h: new Set(words(u.head)), n: u.text.length / 6 }; });
  const avg = bags.reduce((a, b) => a + b.n, 0) / (bags.length || 1);
  const idf = new Map(q.map((w) => { const df = bags.filter((b) => b.c.has(w) || b.h.has(w)).length; return [w, Math.log(1 + (bags.length - df + 0.5) / (df + 0.5))]; }));
  return units.map((u, i) => {
    const b = bags[i]; let score = 0, hit = 0;
    for (const w of q) {
      const f = (b.c.get(w) || 0) + (b.h.has(w) ? 2 : 0);
      if (f) { hit++; score += idf.get(w) * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * b.n / avg)); }
    }
    return { u, score: score * (0.4 + 0.6 * hit / q.length) };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
}
const upcomingLine = (p) => `${p.title} (${hasDate(p) ? `opens ${longDate(p.release_at)}` : 'date to come'}) ${HOME}/${p.slug}`;
const upcomingOut = (p) => ({ slug: p.slug, title: p.title, topic: TOPICS[p.topic], teaser: p.teaser, opens: hasDate(p) ? p.release_at : null, url: `${HOME}/${p.slug}` });

async function search(a) {
  const query = String(a.query || '').slice(0, 300);
  if (!query.trim()) throw new InputError('Give a query.');
  const limit = Math.min(15, Math.max(1, Math.trunc(Number(a.limit)) || 5));
  const lib = await library();
  const units = lib.docs.filter((d) => !a.topic || d.topic === a.topic).flatMap((d) => d.sections.map((s) => ({ head: `${d.title} ${s.heading.replace(/^\d+\. /, '')}`, text: s.text, d, s })));
  if (!a.topic) units.push(...lib.terms.map((t) => ({ head: t.term, text: t.text, t })));
  const hits = rank(query, units).slice(0, limit).map(({ u, score }) => (u.t
    ? { type: 'glossary', title: u.t.term, heading: 'Glossary', text: u.t.text, url: `${HOME}/glossary#${u.t.id}`, score: +score.toFixed(2) }
    : { type: u.d.kind, slug: u.d.slug, title: u.d.title, heading: u.s.heading, text: u.s.text.length > 1500 ? `${u.s.text.slice(0, 1500)}…` : u.s.text, url: u.d.url, score: +score.toFixed(2) }));
  const soon = rank(query, lib.upcoming.filter((p) => !a.topic || p.topic === a.topic).map((p) => ({ head: p.title, text: p.teaser, p }))).slice(0, 3).map((x) => x.u.p);
  const text = (hits.length ? hits.map((h) => `${h.title} / ${h.heading}\n${h.url}\n${h.text}`).join('\n\n---\n\n') : `Nothing open matches "${query}".`) +
    (soon.length ? `\n\nNot open yet:\n${soon.map((p) => `- ${upcomingLine(p)}`).join('\n')}` : '');
  return { content: [{ type: 'text', text }], structuredContent: { query, results: hits, coming_up: soon.map(upcomingOut) } };
}
async function getOne(a) {
  const slug = String(a.slug || '').trim().replace(/^.*\//, '');
  const lib = await library();
  const d = lib.docs.find((x) => x.slug === slug);
  if (!d) {
    const p = lib.upcoming.find((x) => x.slug === slug);
    if (p) return { content: [{ type: 'text', text: `Not open yet: ${upcomingLine(p)}\nReaders can leave an email on that page to get it when it opens.` }], structuredContent: { locked: true, ...upcomingOut(p) } };
    throw new InputError(`No post "${slug}". Use list_conversations to see the slugs.`);
  }
  const text = `${d.title}\n${d.url}\n${d.playbook ? `AI playbook (plain text, made to walk someone through this guide): ${d.playbook}\n` : ''}\n${d.sections.map((s) => `## ${s.heading}\n${s.text}`).join('\n\n')}` + (d.sources.length ? `\n\n## Sources\n${d.sources.map((s) => `- ${s.title}: ${s.url}`).join('\n')}` : '');
  return { content: [{ type: 'text', text }], structuredContent: { locked: false, slug: d.slug, title: d.title, topic: TOPICS[d.topic], url: d.url, ...(d.playbook ? { playbook: d.playbook } : {}), sources: d.sources } };
}
async function list(a) {
  const lib = await library();
  const docs = lib.docs.filter((d) => !a.topic || d.topic === a.topic), soon = lib.upcoming.filter((p) => !a.topic || p.topic === a.topic);
  return { content: [{ type: 'text', text: `Open now:\n${docs.map((d) => `- ${d.title} [${d.slug}] ${d.url}`).join('\n') || '- none'}\n\nComing up:\n${soon.map((p) => `- ${upcomingLine(p)}`).join('\n') || '- none'}` }],
    structuredContent: { open: docs.map((d) => ({ slug: d.slug, title: d.title, type: d.kind, topic: TOPICS[d.topic], url: d.url })), coming_up: soon.map(upcomingOut) } };
}
const RUN = { search_conversations: search, get_conversation: getOne, list_conversations: list };

/* ---------- JSON-RPC ---------- */
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const err = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function handleOne(msg, note) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return err(msg && msg.id, -32600, 'Invalid Request');
  if (msg.id === undefined || msg.id === null) return null;
  const { id, method } = msg, params = msg.params || {};
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize': note('connect', { client: clientName(params) }); return ok({ protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0], capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS });
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS });
    case 'resources/list': return ok({ resources: [] });
    case 'prompts/list': return ok({ prompts: [] });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return err(id, -32602, `Unknown tool: ${params.name}`);
      const args = params.arguments || {};
      try {
        const bad = Object.keys(args).filter((k) => !Object.hasOwn(tool.inputSchema.properties, k));
        if (bad.length) throw new InputError(`Unknown argument: ${bad.join(', ')}. Accepted: ${Object.keys(tool.inputSchema.properties).join(', ')}.`);
        if (args.topic !== undefined && !Object.hasOwn(TOPICS, args.topic)) throw new InputError('topic must be music, photo or make.');
        const result = await RUN[tool.name](args), out = result.structuredContent;
        note(tool.name, tool.name === 'search_conversations' ? { q: out.query, results: out.results.length, item: out.results[0] && (out.results[0].slug || 'glossary') } : { item: out.slug });
        return ok(result);
      } catch (e) {
        if (!(e instanceof InputError)) console.error('conversations-mcp', String(e));
        return ok({ isError: true, content: [{ type: 'text', text: e instanceof InputError ? e.message : `Something went wrong. Try again, or read ${HOME}` }] });
      }
    }
    default: return err(id, -32601, `Method not found: ${method}`);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
export function GET(req) {
  if ((req.headers.get('accept') || '').includes('text/event-stream')) return new Response('This server does not open an SSE stream.', { status: 405, headers: { ...CORS, Allow: 'POST' } });
  return json({ server: SERVER, transport: 'streamable-http (POST JSON-RPC)', tools: TOOLS.map((t) => t.name), site: HOME });
}
export async function POST(req) {
  const raw = await req.text();
  if (raw.length > 65536) return json(err(null, -32600, 'Request too large'), 413);
  const note = mcpLogger(req, 'conversations');
  let body;
  try { body = JSON.parse(raw); } catch { return json(err(null, -32700, 'Parse error'), 400); }
  if (Array.isArray(body)) {
    if (!body.length) return json(err(null, -32600, 'Invalid Request'), 400);
    const out = (await Promise.all(body.slice(0, 20).map((m) => handleOne(m, note)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
  }
  const out = await handleOne(body, note);
  return out ? json(out) : new Response(null, { status: 202, headers: CORS });
}
