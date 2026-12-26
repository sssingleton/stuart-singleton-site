import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { giveBack, ipKey, takeTry } from "./_limit.ts";
import { findRef } from "./_ref.ts";

// payouts v2 (2026-12-26): v1, but shares come out of net, so it also reads Stripe's fee on each payment.
// Referral shares and photo-model royalties, paid through Stripe Connect.
// POST { action, ... }. Deploy with verify_jwt:false; every action checks its own caller:
//   anyone          open, check (is this code live), signup (the person's private link)
//   x-job-token     daily
//   signed-in admin everything else (is_site_admin with the caller's own login)
// All rules and sums live in _sql/2026-12-26-payouts.sql and _sql/2026-12-26-payouts-net.sql. This file only talks to Stripe:
//   reads paid checkouts, refunds and disputes; opens Stripe signup for a person; sends transfers.
// Money leaves in one place, pay(). It comes from the available Stripe balance, because after the refund
// hold the order's own money has usually gone to the bank already.
// deno-lint-ignore-file no-explicit-any

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-job-token" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });
const SITE = "https://stuartsingleton.com";
const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;

class Refused extends Error { constructor(message: string, public status = 400) { super(message); } }

function encode(obj: Record<string, unknown>, p = new URLSearchParams(), prefix = ""): URLSearchParams {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") encode(v as Record<string, unknown>, p, key); else p.append(key, String(v));
  }
  return p;
}

// Throws { sure: true } only when Stripe definitely did nothing.
async function stripe(method: string, path: string, body?: Record<string, unknown>, idem?: string): Promise<any> {
  const headers: Record<string, string> = { Authorization: `Bearer ${Deno.env.get("STRIPE_SECRET_KEY")}` };
  if (idem) headers["Idempotency-Key"] = idem;
  let url = `https://api.stripe.com/v1/${path}`, payload: string | undefined;
  if (body && method === "GET") url += "?" + encode(body);
  else if (body) { payload = encode(body).toString(); headers["Content-Type"] = "application/x-www-form-urlencoded"; }
  const r = await fetch(url, { method, headers, body: payload, signal: AbortSignal.timeout(20000) });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j?.error?.message ?? `Stripe ${r.status}`), { sure: r.status >= 400 && r.status < 500 && r.status !== 409 && r.status !== 429 });
  return j;
}

async function db(sb: any, fn: string, args: Record<string, unknown> = {}): Promise<any> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Refused(error.message);
  return data;
}

// Share of a charge given back, and whether a dispute is still open. A lost dispute counts as given back.
async function moneyBack(charge: any): Promise<{ refunded: number; blocked: boolean }> {
  const refunded = charge.amount ? charge.amount_refunded / charge.amount : 0;
  if (!charge.disputed) return { refunded, blocked: false };
  const d = (await stripe("GET", "disputes", { charge: charge.id, limit: 10 })).data ?? [];
  if (d.some((x: any) => x.status === "lost")) return { refunded: 1, blocked: false };
  return { refunded, blocked: !d.length || d.some((x: any) => !["won", "warning_closed", "prevented"].includes(x.status)) };
}

// errors given: a charge that can't be read is noted and skipped. Not given (just before paying someone): it stops the payout.
async function recheck(sb: any, person: string | null, errors?: string[]): Promise<number> {
  const rows = await db(sb, "payout_recheck", { p_person: person });
  for (const o of rows) {
    try {
      const m = await moneyBack(await stripe("GET", `charges/${o.charge}`));
      await db(sb, "payout_adjust", { p_sid: o.sid, p_refunded: m.refunded, p_blocked: m.blocked });
    } catch (e) {
      if (!errors) throw e;
      errors.push(`${o.sid}: ${(e as Error).message}`);
      await db(sb, "payout_recheck_later", { p_sid: o.sid });
    }
  }
  return rows.length;
}

// Sales so far keep the rates they were made under, so rates can't change while one of them can't be worked out yet.
async function syncForRates(sb: any, changing: boolean) {
  const w = (await sync(sb)).waiting;
  if (w && changing) throw new Refused(`The new rate wasn't saved. ${w === 1 ? "1 order hasn't" : `${w} orders haven't`} been worked out yet, and earlier sales keep the old rate. Check for new sales to see why, or try again in a day or two.`, 409);
}

async function sync(sb: any) {
  const out = { recorded: 0, checked: 0, waiting: 0, errors: [] as string[] };
  for (const sid of await db(sb, "payout_candidates")) {
    try {
      const s = await stripe("GET", `checkout/sessions/${sid}`, { expand: { 0: "payment_intent.latest_charge.balance_transaction" } });
      if (s.payment_status !== "paid" && s.payment_status !== "no_payment_required") continue;
      const ch = s.payment_intent?.latest_charge ?? null;
      if (s.payment_status === "paid" && !ch) throw new Error("no charge on a paid checkout");
      // Bank payments have no fee until they settle. The order waits and is tried again the next day.
      const bt = ch?.balance_transaction;
      if (ch && !(bt?.amount > 0)) { out.waiting++; continue; }
      const m = ch ? await moneyBack(ch) : { refunded: 0, blocked: false };
      const r = await db(sb, "payout_record", {
        p_sid: sid, p_charge: ch?.id ?? null, p_paid_at: new Date((ch?.created ?? s.created) * 1000).toISOString(),
        p_buyer: s.customer_details?.email ?? null,
        p_discount: s.amount_subtotal ? (s.total_details?.amount_discount ?? 0) / s.amount_subtotal : 0,
        p_fee: ch ? bt.fee / bt.amount : 0,
        p_refunded: m.refunded, p_blocked: m.blocked,
      });
      if (r === "recorded") out.recorded++;
      if (r === "waiting") out.waiting++;
    } catch (e) { out.waiting++; out.errors.push(`${sid}: ${(e as Error).message}`); }
  }
  try { out.checked = await recheck(sb, null, out.errors); } catch (e) { out.errors.push((e as Error).message); }
  if (out.errors.length) console.error("payouts sync:", JSON.stringify(out.errors));
  return out;
}

const rate = (v: unknown) => v === "" || v == null ? null : Number(v);
const isReady = (a: any) => a.capabilities?.transfers === "active" && a.payouts_enabled === true;

async function pay(sb: any, person: string) {
  await recheck(sb, person);
  let t = await db(sb, "payout_begin", { p_person: person });
  if (t.retry) {
    // An earlier try ended without an answer. If Stripe has the transfer, it's done. If not, start again from what is owed
    // now, since the order may have been refunded in between. payout_begin made sure that earlier try is long over.
    const found = (await stripe("GET", "transfers", { transfer_group: t.id, limit: 1 })).data?.[0];
    await db(sb, "payout_finish", { p_id: t.id, p_stripe: found?.id ?? null, p_error: "Stripe never got this one" });
    if (found) return { cents: t.cents, name: t.name };
    await recheck(sb, person);
    t = await db(sb, "payout_begin", { p_person: person });
    if (t.retry) throw new Refused("Another payout to them is already open. Refresh the page.");
  }
  // From here the payout is undone only when it is certain nothing left: Stripe was never asked, or it said no to
  // the send itself. Anything else stays "sending" for the next try to look up.
  let asked = false, answered = false;
  try {
    const acct = await stripe("GET", `accounts/${t.account}`);
    if (!isReady(acct)) throw new Refused(`Stripe needs more from ${t.name} before it can pay them. Send their signup link again.`);
    const bal = (await stripe("GET", "balance")).available?.find((b: any) => b.currency === "usd")?.amount ?? 0;
    if (bal < t.cents) throw new Refused(`Your Stripe balance has ${dollars(bal)} available and this payout is ${dollars(t.cents)}. Add funds in Stripe, or raise the minimum balance it keeps.`);
    asked = true;
    const tr = await stripe("POST", "transfers", {
      amount: t.cents, currency: "usd", destination: t.account, transfer_group: t.id,
      description: "Referral and photo royalty payout, stuartsingleton.com", metadata: { payout_id: t.id },
    }, `payout-${t.id}`);
    answered = true;
    await db(sb, "payout_finish", { p_id: t.id, p_stripe: tr.id, p_error: null });
    return { cents: t.cents, name: t.name };
  } catch (e) {
    const err = e as any;
    if (!asked || (!answered && err.sure)) {
      await db(sb, "payout_finish", { p_id: t.id, p_stripe: null, p_error: err.message });
      throw new Refused(`Nothing was sent. ${err.message}`);
    }
    throw new Refused(`Stripe didn't confirm this payout (${err.message}). Wait 10 minutes, then press Finish payout. It checks with Stripe first, so it can't pay twice.`, 502);
  }
}

// The person's private link → a fresh Stripe page. Stripe asks for their ID, tax and bank details, never this site.
async function signup(sb: any, req: Request, key: unknown) {
  const lim = await ipKey(req, "payout-signup");
  if (!(await takeTry(sb, lim, 20, 900))) throw new Refused("Too many tries. Wait 15 minutes and try again.", 429);
  const p = typeof key === "string" ? await db(sb, "payout_signup", { p_key: key }) : null;
  if (!p) throw new Refused("This link has expired. Ask Stuart for a new one.", 404);
  await giveBack(sb, lim);
  let acct = p.account;
  if (acct) {
    const a = await stripe("GET", `accounts/${acct}`);
    await db(sb, "payout_set_stripe", { p_person: p.id, p_account: acct, p_ready: isReady(a) });
    if (isReady(a)) return { done: true };
    if (a.details_submitted && !(a.requirements?.currently_due ?? []).length) return { waiting: true };
  } else {
    // Receive-only Express account. US people only for now, so Stripe's standard agreement applies.
    const a = await stripe("POST", "accounts", {
      country: "US", email: p.email,
      controller: { stripe_dashboard: { type: "express" }, fees: { payer: "application" }, losses: { payments: "application" }, requirement_collection: "stripe" },
      capabilities: { transfers: { requested: true } },
      settings: { payouts: { schedule: { interval: "monthly", monthly_anchor: 1 } } },
      metadata: { payout_person: p.id },
    }, `payout-person-${p.id}`);
    acct = a.id;
    await db(sb, "payout_set_stripe", { p_person: p.id, p_account: acct, p_ready: false });
  }
  const back = `${SITE}/get-paid`; // the page remembers the key, so Stripe never sees it
  return { url: (await stripe("POST", "account_links", { account: acct, type: "account_onboarding", refresh_url: back, return_url: back })).url };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const b = await req.json().catch(() => ({}));
    const url = Deno.env.get("SUPABASE_URL")!;
    const sb = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    if (b.action === "open") return json({ open: await db(sb, "payout_codes_open") });
    if (b.action === "check") return json({ ok: !!(await findRef(sb, req, b.code)) });
    if (b.action === "signup") return json(await signup(sb, req, b.key));

    if (b.action === "daily") {
      if (!(await db(sb, "payout_job_ok", { p_token: req.headers.get("x-job-token") ?? "" }))) return json({ error: "forbidden" }, 403);
      const out: any = { ...(await sync(sb)), paid: 0 };
      for (const id of await db(sb, "payout_auto_list")) {
        try { await pay(sb, id); out.paid++; } catch (e) { out.errors.push((e as Error).message); console.error("auto payout:", (e as Error).message); }
      }
      return json(out);
    }

    const me = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("authorization") ?? "" } } });
    const { data: admin } = await me.rpc("is_site_admin");
    if (admin !== true) return json({ error: "forbidden" }, 403);

    switch (b.action) {
      case "save_settings":
        if (b.args?.is_on !== true) await db(sb, "payout_admin", { p_action: "stop" }); // switching off never waits for Stripe
        {
          const a = b.args ?? {}, old = (await db(sb, "payout_admin", { p_action: "page" })).settings;
          await syncForRates(sb, ["referral_print_pct", "referral_digital_pct", "royalty_print_pct"].some((k) => rate(a[k]) !== rate(old[k])));
        }
        return json(await db(sb, "payout_admin", { p_action: b.action, p_args: b.args ?? {} }));
      case "save_person": {
        const a = b.args ?? {}, old = (await db(sb, "payout_admin", { p_action: "page" })).people.find((x: any) => x.id === a.id);
        if (old && (rate(a.referral_pct) !== old.referral_pct || rate(a.royalty_pct) !== old.royalty_pct)) await syncForRates(sb, true);
        return json(await db(sb, "payout_admin", { p_action: b.action, p_args: a }));
      }
      case "page": case "manual": case "cancel":
        return json(await db(sb, "payout_admin", { p_action: b.action, p_args: b.args ?? {} }));
      case "signup_link":
        return json({ url: `${SITE}/get-paid#${(await db(sb, "payout_admin", { p_action: b.action, p_args: b.args ?? {} })).key}` });
      case "sync": return json(await sync(sb));
      case "pay": return json(await pay(sb, String(b.args?.id)));
      case "check_stripe": {
        const p = (await db(sb, "payout_admin", { p_action: "page" })).people.find((x: any) => x.id === b.args?.id);
        if (!p?.stripe_account) throw new Refused("They haven't opened their signup link yet.");
        const a = await stripe("GET", `accounts/${p.stripe_account}`);
        await db(sb, "payout_set_stripe", { p_person: p.id, p_account: p.stripe_account, p_ready: isReady(a) });
        return json({ ready: isReady(a) });
      }
      default: return json({ error: "unknown action" }, 400);
    }
  } catch (e) {
    if (e instanceof Refused) return json({ error: e.message }, e.status);
    console.error("payouts:", String(e));
    return json({ error: (e as Error).message }, 502);
  }
});
