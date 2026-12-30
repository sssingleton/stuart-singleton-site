import { giveBack, ipKey, takeTry } from "./_limit.ts";

// Referral code → the person it belongs to (public.payout_people.id), or null. A code never changes a price
// and never stops an order: a wrong, old or switched-off code, or any failure here, is simply no referral.
// deno-lint-ignore no-explicit-any
export async function findRef(sb: any, req: Request, raw: unknown): Promise<string | null> {
  try {
    if (typeof raw !== "string" || !/^[A-Z0-9][A-Z0-9-]{2,23}$/i.test(raw.trim())) return null;
    const key = await ipKey(req, "ref-code");
    if (!(await takeTry(sb, key, 30, 900))) return null;
    const { data, error } = await sb.rpc("payout_code", { p_code: raw });
    if (error) { console.error("payout_code:", error.message); return null; }
    if (data) await giveBack(sb, key);
    return data ?? null;
  } catch (e) { console.error("findRef:", String(e)); return null; }
}
