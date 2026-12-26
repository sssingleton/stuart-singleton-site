// Usage counts for the MCP servers on this site, shown on the private tracker (lofi.137music.com/stats).
// Writes go through log_mcp_event() in Supabase (_sql/mcp-usage-2026-12-26.sql) after the reply is sent,
// and a failed write never touches the reply. For Sunbalance only the tool name is sent, never its input; for deals, the offer but not the search words.
// Send "x-137-test: 1" with a test request and it isn't counted as a real agent.
const URL_ = 'https://zbcdeglxwrappriwpxwt.supabase.co/rest/v1/rpc/log_mcp_event';
// The public anon key, the same one index.html ships.
const KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpiY2RlZ2x4d3JhcHByaXdweHd0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM5MzcyODUsImV4cCI6MjA4OTUxMzI4NX0.IMGxd2IIRvVWgA441aLFtH2VujrZgVRehv2Hb2qNEus';

const uaFamily = (ua) => (!ua ? null : /bot|crawl|spider/i.test(ua) ? ua.slice(0, 60) : ua.split(/[\s/]/)[0].slice(0, 40) || null);

/** Returns note(kind, { client, item, q, results }) for one request. */
export function mcpLogger(req, server) {
  const ua = req.headers.get('user-agent') || '';
  const test = req.headers.get('x-137-test') === '1' || ua.includes('137lofi');
  const ip = req.headers.get('x-real-ip') || (req.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  return (kind, more = {}) => {
    const sent = fetch(URL_, {
      method: 'POST', signal: AbortSignal.timeout(4000),
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_server: server, p_kind: kind, p_client: more.client || uaFamily(ua), p_item: more.item ?? null,
        p_q: more.q ?? null, p_results: more.results ?? null, p_ip: ip, p_test: test }),
    }).then((r) => { if (!r.ok) console.error('mcp-log', r.status); }).catch((e) => console.error('mcp-log', String(e)));
    // Vercel's own waitUntil (what @vercel/functions calls), so the write can finish after the reply.
    try { globalThis[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(sent); } catch { /* counted if it lands in time */ }
  };
}
export const clientName = (params) => { const c = params?.clientInfo; return typeof c?.name === 'string' && c.name ? `${c.name}${typeof c.version === 'string' ? ` ${c.version}` : ''}`.slice(0, 80) : null; };
