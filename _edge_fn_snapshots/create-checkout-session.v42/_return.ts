// Where Stripe may send a buyer after checkout. Any other address falls back to the live site,
// so a sale is never refused and a checkout link can't be made to land on someone else's page.
// /api addresses are left out because some of them forward the visitor on.
const HOSTS = new Set([
  "stuartsingleton.com",
  "www.stuartsingleton.com",
  "stuarts-presets.stuartsingleton.com",
]);

export function safeReturn(raw: unknown, fallback: string): string {
  if (typeof raw !== "string" || raw.length > 2000 || !raw.startsWith("https://") || /[\s\\@\u0000-\u001f\u007f]/.test(raw)) return fallback;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.port && HOSTS.has(u.hostname) && !u.pathname.startsWith("/api") ? raw : fallback;
  } catch { return fallback; }
}
