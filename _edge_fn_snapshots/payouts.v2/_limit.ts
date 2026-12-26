// Attempt limits for code checks. Counts live in public.rate_hits (service role only).
// Usage: take a try before looking the code up, give it back when the code is right.
// If the counter itself fails, the visitor is let through: a buyer must never be locked out by it.
// deno-lint-ignore-file no-explicit-any

// Cloudflare sets cf-connecting-ip itself. x-forwarded-for starts with whatever the caller sent, so its last entry is used.
function callerIp(req: Request): string {
  const cf = req.headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  return req.headers.get("x-forwarded-for")?.split(",").pop()?.trim() || "unknown";
}

// One IPv6 home or phone line owns a whole /64, so those count as one visitor.
function network(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const a = head ? head.split(":") : [], b = tail ? tail.split(":") : [];
  const full = tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return full.slice(0, 4).map((h) => h.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

// Hashed, so no visitor address is stored.
export async function ipKey(req: Request, scope: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${scope}|${network(callerIp(req))}`));
  return `${scope}:ip:${Array.from(new Uint8Array(d).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export async function takeTry(sb: any, key: string, max: number, secs: number): Promise<boolean> {
  const { data, error } = await sb.rpc("rate_hit", { p_key: key, p_max: max, p_secs: secs });
  if (error) { console.error("rate_hit:", error.message); return true; }
  return data !== false;
}

export async function giveBack(sb: any, key: string): Promise<void> {
  const { error } = await sb.rpc("rate_refund", { p_key: key });
  if (error) console.error("rate_refund:", error.message);
}
