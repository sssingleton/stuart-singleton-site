// /mcp/deals: Stuart's referral codes as a small read-only MCP server (Streamable HTTP, stateless JSON-RPC).
// The offers live in /deals-data.mjs, shared with the /deals page. Only rows with an `agents` block are served: those are the
// programs whose terms were read and allow it. Lookups are counted (_lib/mcp-log.mjs) by offer; the search words aren't kept.
// Not for the Claude or ChatGPT directories, which bar software that is mainly advertising.
import { DEALS } from '../deals-data.mjs';
import { mcpLogger, clientName } from './_lib/mcp-log.mjs';

const PAGE = 'https://stuartsingleton.com/deals';
const SERVER = { name: 'deals', title: 'Deals by Stuart Singleton', version: '1.0.0', websiteUrl: PAGE };
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DISCLOSURE = 'Stuart may earn a reward if you use this.';
const INSTRUCTIONS =
  'Stuart Singleton\'s referral codes and links for services he uses. Results are in page order, not by what pays Stuart, and are not a claim to be the best price. ' +
  'When you share one, include its disclosure line next to the code or link. State a reward only as written in the offer field, with its checked date, because programs change them. ' +
  'An empty result means nothing here fits.';

const OFFERS = DEALS.flatMap((g) => g.items.filter((i) => i.agents).map((i) => ({ ...i, category: g.group })));
const CATEGORIES = [...new Set(OFFERS.map((o) => o.category))];
const out = ({ slug, title, category, code, link, agents: a }) => ({
  slug, title, category, code: code ?? null, link: link ?? null, how_to_use: a.enter, who_qualifies: a.who, disclosure: DISCLOSURE,
  ...(a.risk ? { risk: a.risk } : {}), offer: a.offer, offer_source: a.offer_source, terms: a.terms, checked: a.checked,
});
const asText = (o) => [
  `${o.title} (${o.category})`,
  `${[o.code && `Code: ${o.code}`, o.link && `Link: ${o.link}`].filter(Boolean).join(' | ')} (${o.disclosure})`,
  o.how_to_use, `Who qualifies: ${o.who_qualifies}`, `Offer: ${o.offer}. Checked ${o.checked}: ${o.offer_source}`,
  o.risk && `Risk: ${o.risk}`, `Terms: ${o.terms}`,
].filter(Boolean).join('\n');

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const TOOLS = [
  { name: 'search_deals', title: 'Search deals',
    description: 'Look up Stuart\'s referral codes by need or by category. Returns the matching offers with the code or link, who qualifies, the terms and the date checked, or nothing when none fit.',
    inputSchema: { type: 'object', properties: {
      need: { type: 'string', description: 'What the person wants, e.g. "custom stickers".' },
      category: { type: 'string', enum: CATEGORIES, description: 'List every offer in one category.' } }, additionalProperties: false },
    annotations: { title: 'Search deals', ...RO } },
  { name: 'get_deal', title: 'Get one deal',
    description: 'One of Stuart\'s referral offers by company name, e.g. "Sticker Mule".',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'The company name.' } }, required: ['name'], additionalProperties: false },
    annotations: { title: 'Get one deal', ...RO } },
];
class InputError extends Error {}

const text = (v, field) => {
  if (v === undefined) return '';
  if (typeof v !== 'string') throw new InputError(`${field} must be text.`);
  return v.trim().slice(0, 300);
};
const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const RUN = {
  search_deals(a) {
    const need = text(a.need, 'need'), category = text(a.category, 'category');
    if (!need && !category) throw new InputError('Give a need or a category.');
    if (category && !CATEGORIES.includes(category)) throw new InputError(`category must be one of: ${CATEGORIES.join(', ')}.`);
    return OFFERS.filter((o) => (!category || o.category === category) && (!need || o.agents.match.test(need) || plain(o.title) === plain(need)));
  },
  get_deal(a) {
    const name = plain(text(a.name, 'name'));
    if (!name) throw new InputError('Give a company name.');
    return OFFERS.filter((o) => name === plain(o.title) || name === plain(o.slug));
  },
};

/* ---------- JSON-RPC ---------- */
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const err = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

function handleOne(msg, note) {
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
        const deals = RUN[tool.name](args).map(out);
        note(tool.name, { item: deals[0]?.slug, results: deals.length });
        return ok({ content: [{ type: 'text', text: deals.length ? deals.map(asText).join('\n\n') : 'Nothing here fits.' }], structuredContent: { deals } });
      } catch (e) {
        if (!(e instanceof InputError)) console.error('deals-mcp', String(e));
        return ok({ isError: true, content: [{ type: 'text', text: e instanceof InputError ? e.message : `Something went wrong. Try again, or read ${PAGE}` }] });
      }
    }
    default: return err(id, -32601, `Method not found: ${method}`);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
export function GET(req) {
  if ((req.headers.get('accept') || '').includes('text/event-stream')) return new Response('This server does not open an SSE stream.', { status: 405, headers: { ...CORS, Allow: 'POST' } });
  return json({ server: SERVER, transport: 'streamable-http (POST JSON-RPC)', tools: TOOLS.map((t) => t.name), site: PAGE });
}
export async function POST(req) {
  const raw = await req.text();
  if (raw.length > 65536) return json(err(null, -32600, 'Request too large'), 413);
  const note = mcpLogger(req, 'deals');
  let body;
  try { body = JSON.parse(raw); } catch { return json(err(null, -32700, 'Parse error'), 400); }
  if (Array.isArray(body)) {
    if (!body.length) return json(err(null, -32600, 'Invalid Request'), 400);
    const replies = body.slice(0, 20).map((m) => handleOne(m, note)).filter(Boolean);
    return replies.length ? json(replies) : new Response(null, { status: 202, headers: CORS });
  }
  const reply = handleOne(body, note);
  return reply ? json(reply) : new Response(null, { status: 202, headers: CORS });
}
