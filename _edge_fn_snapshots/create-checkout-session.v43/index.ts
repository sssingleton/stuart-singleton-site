import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { giveBack, ipKey, takeTry } from "./_limit.ts";
import { findRef } from "./_ref.ts";
import { safeReturn } from "./_return.ts";

// create-checkout-session v43 (2026-12-30): v41 (Printify) plus v42 (client galleries pay shop prices).
//   Deploy this instead of v41, which would refuse every client gallery print order.
// Rollback: run _sql/2026-12-30-printify-off.sql, then redeploy _edge_fn_snapshots/create-checkout-session.v42/ with verify_jwt:false.

// create-checkout-session v41 (2026-12-30, Printify posters and postcards):
//   * A print_products row with a `printify` value is made by Printify instead of Prodigi. In pricing:"set" its
//     shipping comes from the rates in that value ([first item, each extra] in cents per country), not from
//     prodigi_quotes, and it can only ship to the countries listed there. A cart with both kinds pays both.
//   * `printify.trim` = the photo is trimmed to the card's shape, so proportions may differ by that much.
//   * No row has a `printify` value until _sql/2026-12-30-printify-on.sql runs. Until then this is exactly v40.
// Needs _sql/2026-12-30-printify.sql first (it adds the column).
// Rollback: run _sql/2026-12-30-printify-off.sql, then redeploy _edge_fn_snapshots/create-checkout-session.v40/ with verify_jwt:false.

// create-checkout-session v40 (2026-12-26, referral and model payouts):
//   * Optional body.ref (a referral code). A live code is saved as print_orders.ref_person and
//     metadata[ref]=1; anything else is ignored. It never changes a price or refuses an order.
//   * print_orders.items[] also carries unit_cents (what was charged for one copy), so a referral or
//     model share can be worked out later without guessing. Everything else is exactly v39.
// Rollback: redeploy _edge_fn_snapshots/create-checkout-session.v39/ with verify_jwt:false.

// create-checkout-session v39 (2026-12-26): Stripe only returns buyers to our own sites (_return.ts); any
//   other successUrl/cancelUrl becomes the live site. 40 wrong gallery codes per visitor every 15 minutes.
//   Prices, sizes, countries and shipping are exactly v38. A checkout tested on a Vercel preview now returns
//   to the live site.
// Rollback: redeploy _edge_fn_snapshots/create-checkout-session.v38.ts with verify_jwt:false.

// create-checkout-session v38 (2026-12-19, Option D: set prices, shipping at checkout):
//   * Optional body.pricing === "set". Each print is charged print_products.set_price_cents (no
//     shipping inside it) and the order pays Prodigi's real Standard shipping to body.destination
//     as its own Stripe shipping line, rounded UP to the whole dollar, including the tax Prodigi
//     adds to shipping (US: the 9.76% Prodigi bills on US production; elsewhere the VAT ratio
//     from the quote).
//   * Shipping source: one item (one copy) = the public.prodigi_quotes row for that SKU and
//     country (refreshed hourly by quote-sweep). More than one copy = one live Prodigi quote for
//     the whole cart (Prodigi ships a cart together, so this is cheaper than adding rows up),
//     6 s timeout; if it fails, the rows are added up instead.
//   * Countries: every country where prodigi_quotes has a priced quote for EVERY SKU in the cart.
//     The per-SKU countries lists and shipping_surcharges are NOT used in this mode.
//   * quoteOnly without destination returns the lines, subtotal and allowedCountries with
//     shippingCents null. A real checkout in this mode REQUIRES a destination (400 otherwise).
//   * Without pricing:"set" every line behaves exactly as v37 (legacy all-in price + free
//     shipping), so client galleries, cached pages and old carts keep working.
// Rollback: redeploy _edge_fn_snapshots/create-checkout-session.v37.ts with verify_jwt:false.

// create-checkout-session v37 (2026-11-02, canvas launch):
//   * Bulk tiers apply to PAPER (GLOBAL-FAP-*) only. Before this, "not framed" meant paper, so
//     canvas / float canvas would have taken 15–25% off and dropped to ~20% margin.
//   * Nothing else changed: canvas prices, countries and attributes come from print_products.
// Rollback: redeploy _edge_fn_snapshots/create-checkout-session.v35.ts (live as deploy v36) with verify_jwt:false.

// create-checkout-session v35 (2026-10-20, client gallery prints):
//   * Optional body.gallery = { slug, code } with items[].galleryPhotoId (uuid) instead of photoId.
//     The gallery must be active, unexpired and the code right; each photo must belong to it AND be
//     unlocked. Size gate uses the client master's own pixel dims. A gallery cart may not mix in
//     shop photos. No product image is sent to Stripe (client photos stay private, Decision 241).
//   * print_orders row: photo_id NULL, gallery_id set, items[].gallery_photo_id. metadata[gallery_id].
//   * Without body.gallery every line of this function behaves exactly as v33/v34.
// Rollback: redeploy _edge_fn_snapshots/create-checkout-session.v33.ts with verify_jwt:false.
// create-checkout-session v33 (2026-10-14, ship-to picker):
//   * Optional body.destination (ISO-2). Items that don't ship free there are charged the
//     per-SKU fee in public.shipping_surcharges (framed to CA/AU/NZ/JP/IS/PH/IN, priced to
//     ~34% margin from live Prodigi quotes). Stripe's address form is locked to that country
//     and the fee is the shipping line ("Express courier shipping"). Unpriced = 422.
//   * quoteOnly also returns destination, shippingCents, allowedCountries.
//   * No destination = v32 behaviour exactly (checkout.html / Meta and old pages unaffected).
// Rollback: redeploy _edge_fn_snapshots/create-checkout-session.v32.ts with verify_jwt:false.
// create-checkout-session v32 (2026-10-12, Meta Shops):
//   * Optional items[].title (display only, sanitized, <=120 chars). When present it becomes the
//     Stripe line name so it matches the Meta catalog title (checkout.html sends it for Meta
//     shop carts). Price, SKU and size gate are unchanged and still server-side.
//   * Size/frame/discount moved to the line DESCRIPTION; discount reads
//     "15% bulk discount (4 prints)" instead of being appended to the name as "(set of 4)".
// Rollback: redeploy _edge_fn_snapshots/create-checkout-session.v31.ts with verify_jwt:false.
// create-checkout-session v31 (2026-10-05, Shop v2 bulk tiers):
//   * BULK_TIERS: paper prints only. 3+ paper copies in one order = 15% off each paper
//     print, 5+ = 20%, 10+ = 25%. Framed lines never discount (frame shipping scales per
//     piece; live quotes 2026-10-03). The cart in index.html mirrors these numbers.
//   * quoteOnly:true returns the priced lines and creates nothing (no Stripe session,
//     no print_orders row). Used for testing and safe to call any time.
// Rollback: redeploy _edge_fn_snapshots/create-checkout-session.v30.ts with verify_jwt:false.
// create-checkout-session v30 (2026-09-24, Shop v2 Phase 0):
//   * Prices, labels, print sizes and shipping countries now come from public.print_products.
//     Seeded to match v29 exactly, so buyers see no change. If the table can't be read, the
//     constants below are used instead (they are the v29 values, kept as the fallback).
//   * Inactive products are refused (the two dead framed SKUs, which Prodigi can't make).
//   * Allowed countries = the countries EVERY item in the cart can ship to.
//   * metadata[kind]=print so the webhook can tell print checkouts from preset/gallery ones.
// Rollback: redeploy _edge_fn_snapshots/create-checkout-session.v29.ts with verify_jwt:false.
// create-checkout-session v27 — MULTI-ITEM CART + backward-compatible single item
// v27 (2026-08-18): shipping opened from 4 countries to 35, and the framed rule
//   flipped from a blocklist to an allowlist. See SHIPPING COUNTRIES below.
// v25/v26 (2026-08-03): AU added to the old framed blocklist.
// ⚠️ verify_jwt MUST stay FALSE — the storefront calls this anonymously with only an
// `apikey` header and no Authorization header. Turning it on returns 401
// UNAUTHORIZED_NO_AUTH_HEADER and takes down ALL checkout, cart and Buy It Now alike.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const SKU_LABELS: Record<string, string> = {
  "GLOBAL-FAP-4X6":   "Fine Art Print — 4×6\"",
  "GLOBAL-FAP-6X9":   "Fine Art Print — 6×9\"",
  "GLOBAL-FAP-6X8":   "Fine Art Print — 6×8\"",
  "GLOBAL-FAP-8X10":  "Fine Art Print — 8×10\"",
  "GLOBAL-FAP-8X12":  "Fine Art Print — 8×12\"",
  "GLOBAL-FAP-9X12":  "Fine Art Print — 9×12\"",
  "GLOBAL-FAP-12X16": "Fine Art Print — 12×16\"",
  "GLOBAL-FAP-12X18": "Fine Art Print — 12×18\"",
  "GLOBAL-FAP-16X24": "Fine Art Print — 16×24\"",
  "GLOBAL-FAP-18X24": "Fine Art Print — 18×24\"",
  "GLOBAL-FAP-24X36": "Fine Art Print — 24×36\"",
  "GLOBAL-CFPM-MOTH-8X12":  "Framed Print — 8×12\"",
  "GLOBAL-CFPM-MOTH-16X24": "Framed Print — 16×24\"",
  "GLOBAL-CFPM-8X10":  "Framed Print — 8×10\"",
  "GLOBAL-CFPM-12X16": "Framed Print — 12×16\"",
  "GLOBAL-CFPM-16X24": "Framed Print — 16×24\"",
};

const PRICES_CENTS: Record<string, number> = {
  "GLOBAL-FAP-4X6":   2900,
  "GLOBAL-FAP-6X9":   3500,
  "GLOBAL-FAP-8X12":  4500,
  "GLOBAL-FAP-16X24": 7900,
  "GLOBAL-FAP-24X36": 11500,
  "GLOBAL-FAP-6X8":   2900,
  "GLOBAL-FAP-9X12":  4500,
  "GLOBAL-FAP-12X16": 5900,
  "GLOBAL-FAP-8X10":  3500,
  "GLOBAL-FAP-12X18": 5900,
  "GLOBAL-FAP-18X24": 8500,
  "GLOBAL-CFPM-MOTH-8X12":  11900,
  "GLOBAL-CFPM-MOTH-16X24": 24500,
  "GLOBAL-CFPM-8X10":  12000,
  "GLOBAL-CFPM-12X16": 16000,
  "GLOBAL-CFPM-16X24": 20900,
};

// [minimum paper copies in the order, percent off each paper print]. Highest tier first.
// 🔴 MIRRORED in index.html (BULK_TIERS). Change both together.
const BULK_TIERS: Array<[number, number]> = [[10, 25], [5, 20], [3, 15]];
function bulkPct(paperCopies: number): number {
  for (const [min, pct] of BULK_TIERS) if (paperCopies >= min) return pct;
  return 0;
}

const MIN_PRINT_DPI = 200;
const RATIO_TOLERANCE = 0.06;
const NO_MASTER_ASSUMED_LONG_PX = 2048;

const SKU_PRINT_DIMS: Record<string, { shortIn: number; longIn: number; ratio: number }> = {
  "GLOBAL-FAP-4X6":   { shortIn: 4,  longIn: 6,  ratio: 1.5 },
  "GLOBAL-FAP-6X9":   { shortIn: 6,  longIn: 9,  ratio: 1.5 },
  "GLOBAL-FAP-8X12":  { shortIn: 8,  longIn: 12, ratio: 1.5 },
  "GLOBAL-FAP-16X24": { shortIn: 16, longIn: 24, ratio: 1.5 },
  "GLOBAL-FAP-24X36": { shortIn: 24, longIn: 36, ratio: 1.5 },
  "GLOBAL-CFPM-MOTH-8X12":  { shortIn: 8,  longIn: 12, ratio: 1.5 },
  "GLOBAL-CFPM-MOTH-16X24": { shortIn: 16, longIn: 24, ratio: 1.5 },
  "GLOBAL-FAP-6X8":   { shortIn: 6,  longIn: 8,  ratio: 4 / 3 },
  "GLOBAL-FAP-9X12":  { shortIn: 9,  longIn: 12, ratio: 4 / 3 },
  "GLOBAL-FAP-12X16": { shortIn: 12, longIn: 16, ratio: 4 / 3 },
  "GLOBAL-FAP-8X10":  { shortIn: 8,  longIn: 10, ratio: 10 / 8 },
  "GLOBAL-FAP-12X18": { shortIn: 12, longIn: 18, ratio: 1.5 },
  "GLOBAL-FAP-18X24": { shortIn: 18, longIn: 24, ratio: 24 / 18 },
  "GLOBAL-CFPM-8X10":  { shortIn: 8,  longIn: 10, ratio: 10 / 8 },
  "GLOBAL-CFPM-12X16": { shortIn: 12, longIn: 16, ratio: 4 / 3 },
  "GLOBAL-CFPM-16X24": { shortIn: 16, longIn: 24, ratio: 1.5 },
};

function sizeAllowed(
  skuUpper: string,
  masterLong: number | null,
  masterShort: number | null,
  dimsIn?: { shortIn: number; longIn: number; ratio: number; minDpi?: number },
  tolerance = RATIO_TOLERANCE,
): { ok: boolean; reason?: string } {
  const dims: { shortIn: number; longIn: number; ratio: number; minDpi?: number } | undefined = dimsIn ?? SKU_PRINT_DIMS[skuUpper];
  if (!dims) return { ok: true };
  const neededLongPx = dims.longIn * (dims.minDpi ?? MIN_PRINT_DPI);
  if (!masterLong || !masterShort) {
    if (NO_MASTER_ASSUMED_LONG_PX >= neededLongPx) return { ok: true };
    return { ok: false, reason: "This size isn’t available for this photo yet — a larger version is being prepared." };
  }
  if (masterLong < neededLongPx) {
    return { ok: false, reason: "This size isn’t available at print quality for this photo." };
  }
  const masterRatio = masterLong / masterShort;
  if (Math.abs(masterRatio - dims.ratio) > tolerance) {
    return { ok: false, reason: "This size’s proportions don’t match this photo." };
  }
  return { ok: true };
}

// ───────────────────────── SHIPPING COUNTRIES ─────────────────────────
// Widened 2026-08-18 from ["US","CA","GB","AU"] to 35. Every country below was
// quoted live against /v4.0/quotes on 2026-08-18 — no country is here on an
// estimate. Margin is worst-SKU (4×6 @ $29, the thinnest item in the catalog)
// net of Stripe 2.9% + $0.30.
//
// The finding that drove it: EUROPE IS THE BEST MARKET, better than the US on
// every single SKU. US worst-SKU is 40%; every European destination is 48–58%,
// because Prodigi prints them in an EU lab instead of shipping long-haul.
//
// Thin but deliberately included, consistent with the existing precedent that
// accepted CA 4×6 at 24.6% as an entry-size gateway:
//   JP 21% · CA 25% · NZ 36% · AU 39%
// Every other destination is 48%+.
const PAPER_COUNTRIES = [
  // North America + Pacific
  "US", "CA", "AU", "NZ", "JP",
  // UK + Europe / EEA / CH
  "GB", "IE", "FR", "DE", "NL", "BE", "LU", "ES", "PT", "IT", "AT", "CH",
  "DK", "SE", "NO", "FI", "IS", "PL", "CZ", "SK", "HU", "SI", "HR", "RO",
  "BG", "GR", "EE", "LV", "LT", "MT",
];

// FRAMED is an ALLOWLIST, not a blocklist, and that is the whole point.
//
// A blocklist is how this broke before: CA framed was blocked in June 2026, AU
// was never quoted, and AU framed quietly shipped at 3.5–4.4% margin until it
// was caught in August. The failure mode of a blocklist is silent money loss;
// the failure mode of an allowlist is a customer who cannot buy a frame, which
// is visible and recoverable.
//
// So: a country only appears here if a framed SKU has actually been quoted to
// it. All figures 2026-08-18 live quotes, worst of 8×12 ($119) and 16×24 ($245).
//
// Deliberately absent, all long-haul DHL Express, all quoted and all unusable:
//   IS 2% · NZ 2% · JP 2% · AU 3.5–4.4% · CA 8.1–9.5%
// Frames cost more to fly than the frame is worth. Paper still ships to all of
// them, which is why this list is separate from PAPER_COUNTRIES.
//
// 🔴 ADDING A COUNTRY TO PAPER_COUNTRIES DOES NOT ADD IT HERE, ON PURPOSE.
// Quote the framed SKUs first, then add it here if it clears ~35%.
const FRAMED_COUNTRIES = [
  "US", "GB", "IE", "FR", "DE", "NL", "BE", "LU", "ES", "PT", "IT", "AT", "CH",
  "DK", "SE", "NO", "FI", "PL", "CZ", "SK", "HU", "SI", "HR", "RO", "BG",
  "GR", "EE", "LV", "LT", "MT",
];

type Product = { sku: string; label: string; price: number; setPrice: number | null; attrs: Record<string, string>; dims: { shortIn: number; longIn: number; ratio: number; minDpi: number }; countries: string[]; printify: Printify | null };

// How Printify makes and ships a product. ship = { country: [first item, each extra] } in cents.
type Printify = { blueprint: number; provider: number; trim?: number; ship: Record<string, [number, number]> };

// Active print products from the catalog table, keyed by SKU. null = table unreadable,
// in which case the caller uses the v29 constants.
// deno-lint-ignore no-explicit-any
async function loadProducts(supabase: any): Promise<Record<string, Product | false> | null> {
  try {
    const { data, error } = await supabase.from("print_products")
      .select("sku,label,price_cents,set_price_cents,attributes,option_attributes,short_in,long_in,ratio,min_dpi,countries,active,channel,printify");
    if (error || !data || !data.length) { console.error("print_products unavailable, using constants:", error?.message ?? "empty"); return null; }
    const out: Record<string, Product | false> = {};
    for (const r of data) {
      if (!r.active || r.channel === "client") { out[r.sku] = false; continue; }
      out[r.sku] = {
        sku: r.sku, label: r.label, price: r.price_cents, setPrice: r.set_price_cents ?? null, attrs: prodigiAttrs(r.attributes, r.option_attributes),
        dims: { shortIn: Number(r.short_in), longIn: Number(r.long_in), ratio: Number(r.ratio), minDpi: r.min_dpi ?? MIN_PRINT_DPI },
        countries: r.countries ?? [], printify: r.printify ?? null,
      };
    }
    return out;
  } catch (e) { console.error("loadProducts threw:", String(e)); return null; }
}


// Prodigi attributes for a quote: fixed attributes + the first value of each buyer option
// (frame colour does not change shipping), same rule as quote-sweep.
// deno-lint-ignore no-explicit-any
function prodigiAttrs(fixed: any, options: any): Record<string, string> {
  const a: Record<string, string> = { ...(fixed ?? {}) };
  for (const [k, vals] of Object.entries(options ?? {})) if (!(k in a) && Array.isArray(vals) && vals.length) a[k] = String(vals[0]);
  return a;
}

// Printify shipping (cents) for the cart, or null when something in it can't go there. Within one product the dearest
// first-item rate applies once and every other piece pays its extra-item rate; posters and postcards are separate parcels.
function printifyShipping(dest: string, cart: Array<{ copies: number; printify: Printify }>): number | null {
  const first = new Map<string, number>();
  let extra = 0;
  for (const c of cart) {
    const r = c.printify.ship[dest];
    if (!r) return null;
    const k = c.printify.provider + ":" + c.printify.blueprint;
    first.set(k, Math.max(first.get(k) ?? 0, r[0] - r[1]));
    extra += r[1] * c.copies;
  }
  return [...first.values()].reduce((n, v) => n + v, extra);
}

const US_PRODIGI_TAX = 0.0976; // Prodigi bills sales tax on US production orders (quote-sweep uses the same figure)
const toDollarUp = (c: number) => Math.ceil(c / 100) * 100;

type QuoteRow = { sku: string; country: string; ok: boolean; items_cents: number | null; shipping_cents: number | null; tax_cents: number | null };

// Shipping (cents, before rounding) to one country for the cart, and where the number came from.
async function shippingFor(
  // deno-lint-ignore no-explicit-any
  supabase: any, dest: string, cart: Array<{ sku: string; copies: number; attrs: Record<string, string> }>,
): Promise<{ cents: number; source: "table" | "live" } | null> {
  const skus = [...new Set(cart.map((c) => c.sku))];
  const { data } = await supabase.from("prodigi_quotes").select("sku,country,ok,items_cents,shipping_cents,tax_cents").eq("country", dest).in("sku", skus);
  // A failed re-quote only flips ok/error and keeps the last good numbers, so use any row with a price.
  const rows = new Map<string, QuoteRow>(((data ?? []) as QuoteRow[]).filter((r) => r.shipping_cents != null).map((r) => [r.sku, r]));
  const rate = (items: number, ship: number, tax: number) => dest === "US" ? US_PRODIGI_TAX : (items + ship > 0 ? Math.max(0, tax) / (items + ship) : 0);
  let table: number | null = 0;
  for (const c of cart) {
    const r = rows.get(c.sku);
    if (!r || r.shipping_cents == null) { table = null; break; }
    table += r.shipping_cents * (1 + rate(r.items_cents ?? 0, r.shipping_cents, r.tax_cents ?? 0)) * c.copies;
  }
  const copies = cart.reduce((n, c) => n + c.copies, 0);
  if (copies > 1 || table === null) {
    const key = Deno.env.get("PRODIGI_API_KEY");
    if (key) {
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 6000);
        const r = await fetch("https://api.prodigi.com/v4.0/quotes", {
          method: "POST", signal: ctl.signal,
          headers: { "X-API-Key": key, "Content-Type": "application/json" },
          body: JSON.stringify({
            shippingMethod: "Standard", destinationCountryCode: dest, currencyCode: "USD",
            items: cart.map((c) => ({ sku: c.sku, copies: c.copies, attributes: c.attrs, assets: [{ printArea: "default" }] })),
          }),
        });
        clearTimeout(t);
        const d = await r.json().catch(() => null);
        const q = d?.quotes?.[0];
        // deno-lint-ignore no-explicit-any
        const amt = (v: any) => { const n = Number(v && typeof v === "object" ? v.amount : v); return Number.isFinite(n) ? Math.round(n * 100) : null; };
        const ship = amt(q?.costSummary?.shipping), items = amt(q?.costSummary?.items) ?? 0;
        if (r.ok && q && ship != null && (!d?.outcome || /created/i.test(d.outcome))) {
          const total = amt(q.costSummary?.totalCost) ?? items + ship;
          const tax = amt(q.costSummary?.totalTax) ?? Math.max(0, total - items - ship);
          return { cents: ship * (1 + rate(items, ship, tax)), source: "live" };
        }
        console.error("live cart quote unusable:", r.status, JSON.stringify(d)?.slice(0, 300));
      } catch (e) { console.error("live cart quote failed:", String(e)); }
    }
  }
  return table === null ? null : { cents: table, source: "table" };
}

// Countries where every SKU in the cart has a priced Prodigi quote (pricing:"set" mode).
// deno-lint-ignore no-explicit-any
async function quotedCountries(supabase: any, skus: string[]): Promise<string[]> {
  const uniq = [...new Set(skus)];
  const { data } = await supabase.from("prodigi_quotes").select("sku,country").not("shipping_cents", "is", null).in("sku", uniq);
  const per = new Map<string, Set<string>>();
  for (const r of (data ?? []) as Array<{ sku: string; country: string }>) {
    if (!per.has(r.country)) per.set(r.country, new Set());
    per.get(r.country)!.add(r.sku);
  }
  return [...per.entries()].filter(([, s]) => s.size === uniq.length).map(([c]) => c).sort();
}

// Per-SKU extra shipping (cents) to one country, from public.shipping_surcharges.
// Missing table or no rows = {} (nothing has a fee, so nothing outside the free lists can ship).
// deno-lint-ignore no-explicit-any
async function loadSurcharges(supabase: any, country: string): Promise<Record<string, number>> {
  try {
    const { data, error } = await supabase.from("shipping_surcharges").select("sku,fee_cents").eq("country", country);
    if (error) { console.error("shipping_surcharges unavailable:", error.message); return {}; }
    const out: Record<string, number> = {};
    for (const r of data ?? []) out[r.sku] = r.fee_cents;
    return out;
  } catch (e) { console.error("loadSurcharges threw:", String(e)); return {}; }
}

// deno-lint-ignore no-explicit-any
async function masterDims(supabase: any, photoId: number | string): Promise<{ long: number | null; short: number | null }> {
  try {
    const { data: masters, error } = await supabase
      .from("photo_assets")
      .select("width,height,is_print_default,created_at")
      .eq("photo_id", photoId)
      .eq("variant", "print-master")
      .order("is_print_default", { ascending: false })
      .order("created_at", { ascending: false });
    if (error) { console.error("size-gate master lookup error:", error.message); return { long: null, short: null }; }
    const m = (masters ?? []).find((a: { width: number; height: number }) => a.width && a.height);
    if (m) return { long: Math.max(m.width, m.height), short: Math.min(m.width, m.height) };
  } catch (e) { console.error("masterDims threw:", String(e)); }
  return { long: null, short: null };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const json = (obj: unknown, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: { ...CORS, "Content-Type": "application/json" } });

  try {
    const bodyIn = await req.json();
    const { successUrl, cancelUrl } = bodyIn;
    if (!successUrl || !cancelUrl) return json({ error: "successUrl and cancelUrl are required" }, 400);

    let rawItems: Array<{ photoId: unknown; galleryPhotoId?: unknown; sku: unknown; frameColor?: unknown; variant?: unknown; copies?: unknown; title?: unknown }>;
    if (Array.isArray(bodyIn.items) && bodyIn.items.length) {
      rawItems = bodyIn.items;
    } else if (bodyIn.photoId && bodyIn.sku) {
      rawItems = [{ photoId: bodyIn.photoId, sku: bodyIn.sku, frameColor: bodyIn.frameColor, variant: bodyIn.variant, copies: bodyIn.copies ?? 1 }];
    } else {
      return json({ error: "Provide items[] or photoId + sku" }, 400);
    }
    if (rawItems.length > 30) return json({ error: "Too many items in one order." }, 400);

    const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeKey) throw new Error("STRIPE_SECRET_KEY not set");
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    type Clean = { attrs: Record<string, string>; photoId: string | number | null; galleryPhotoId: string | null; sku: string; frameColor: string | null; variant: string; copies: number; unitPrice: number; label: string; src: string; framed: boolean; paper: boolean; title: string | null; extra: string; printify: Printify | null };
    const clean: Clean[] = [];
    let anyFramed = false;
    const products = await loadProducts(supabase);
    const setMode = bodyIn.pricing === "set";
    let countrySets: string[][] = [];

    // ── CLIENT GALLERY (v35) ── resolved once; every item must then be a gallery photo.
    let galleryId: string | null = null;
    if (bodyIn.gallery != null) {
      const gs = bodyIn.gallery?.slug, gc = bodyIn.gallery?.code;
      if (typeof gs !== "string" || typeof gc !== "string") return json({ error: "Gallery not found." }, 404);
      const key = await ipKey(req, "client-gallery");
      if (!(await takeTry(supabase, key, 40, 900))) return json({ error: "Too many tries. Wait 15 minutes and try again." }, 429);
      const { data: gal } = await supabase.from("client_galleries")
        .select("id,access_code,is_active,expires_at").eq("slug", gs.toLowerCase()).maybeSingle();
      if (!gal || !gal.is_active || String(gal.access_code).toUpperCase() !== gc.trim().toUpperCase()) return json({ error: "Gallery not found." }, 404);
      await giveBack(supabase, key);
      if (gal.expires_at && new Date(gal.expires_at).getTime() < Date.now()) return json({ error: "This gallery has expired." }, 410);
      galleryId = gal.id;
    }

    for (const raw of rawItems) {
      const galleryPhotoId = galleryId && typeof raw.galleryPhotoId === "string" ? raw.galleryPhotoId : null;
      if (galleryId && !galleryPhotoId) return json({ error: "Gallery orders can only include photos from that gallery." }, 400);
      const photoId = galleryPhotoId ? null : raw.photoId as string | number;
      const skuUpper = String(raw.sku ?? "").toUpperCase();
      const copies = Math.max(1, Math.min(20, parseInt(String(raw.copies ?? 1), 10) || 1));
      if ((!photoId && !galleryPhotoId) || !skuUpper) return json({ error: "Each item needs photoId + sku" }, 400);

      const product = products ? products[skuUpper] : undefined;
      if (products && product === false) return json({ error: `This size is no longer available: ${raw.sku}` }, 400);
      const unitPrice = setMode
        ? (product ? product.setPrice ?? undefined : undefined)
        : (product ? product.price : (products ? undefined : PRICES_CENTS[skuUpper]));
      if (setMode && !unitPrice) return json({ error: products ? `This size can't be bought right now: ${raw.sku}` : "Checkout is busy. Please try again in a minute." }, products ? 400 : 503);
      if (!unitPrice) return json({ error: `Unknown SKU: ${raw.sku}` }, 400);
      if (product) countrySets.push(product.countries);

      const variantClean = (raw.variant === "bordered" || raw.variant === "alt-crop") ? String(raw.variant) : "print-master";
      const framed = skuUpper.startsWith("GLOBAL-CFPM");
      if (framed) anyFramed = true;

      let src = "";
      let long: number | null, short: number | null;
      if (galleryPhotoId) {
        const { data: gp } = await supabase.from("client_gallery_photos")
          .select("id,width,height").eq("id", galleryPhotoId).eq("gallery_id", galleryId).maybeSingle();
        if (!gp) return json({ error: "Photo not found in this gallery." }, 404);
        const { data: un } = await supabase.from("client_gallery_unlocks").select("id").eq("photo_id", galleryPhotoId).maybeSingle();
        if (!un) return json({ error: "Unlock this photo before ordering a print of it." }, 403);
        long = gp.width && gp.height ? Math.max(gp.width, gp.height) : null;
        short = gp.width && gp.height ? Math.min(gp.width, gp.height) : null;
      } else {
        const { data: photo, error: photoErr } = await supabase
          .from("photos").select("id, src, for_sale").eq("id", photoId).single();
        if (photoErr || !photo) return json({ error: `Photo not found: ${photoId}` }, 404);
        if (!photo.for_sale) return json({ error: "A photo in your cart is not available for purchase." }, 403);
        src = photo.src;
        ({ long, short } = await masterDims(supabase, photoId as string | number));
      }

      const gate = sizeAllowed(skuUpper, long, short, product ? product.dims : undefined, product ? product.printify?.trim : undefined);
      if (!gate.ok) {
        console.log("size-gate blocked:", JSON.stringify({ photoId, galleryPhotoId, sku: skuUpper, long, short }));
        return json({ error: gate.reason ?? "A size in your cart isn’t available for that photo." }, 422);
      }

      const label = (product ? product.label : SKU_LABELS[skuUpper]) ?? skuUpper;
      let description = raw.frameColor ? `${label} — ${raw.frameColor} frame` : label;
      if (variantClean === "bordered") description += " — white border";

      const titleRaw = typeof raw.title === "string" ? raw.title : "";
      const title = titleRaw.replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 120) || null;

      clean.push({
        attrs: product ? { ...product.attrs, ...(raw.frameColor && product.attrs.color !== undefined ? { color: String(raw.frameColor).toLowerCase() } : {}) } : {},
        photoId, galleryPhotoId, sku: skuUpper, frameColor: (raw.frameColor as string) ?? null,
        variant: variantClean, copies, unitPrice, label: description, src, framed, paper: skuUpper.startsWith("GLOBAL-FAP"),
        title, extra: "", printify: product ? product.printify : null,
      });
    }

    // Every item must be able to ship to the address, so offer only the countries all items
    // share (table path). Fallback path: v29 rule, one framed item restricts the whole order.
    let allowedCountries = anyFramed
      ? PAPER_COUNTRIES.filter((c) => FRAMED_COUNTRIES.includes(c))
      : PAPER_COUNTRIES;
    if (products && countrySets.length === clean.length) {
      allowedCountries = countrySets.reduce((acc, set) => acc.filter((c) => set.includes(c)));
    }
    // ── DESTINATION (v33) ── optional. The buy window's ship-to picker sends it when the buyer
    // chose a country or when a fee applies. Each item either ships free there (its country
    // list) or has a row in shipping_surcharges; otherwise the order is refused. Stripe's
    // address form is then locked to that one country, so the fee and the address can't differ.
    // No destination = the v32 behaviour, unchanged.
    const destRaw = typeof bodyIn.destination === "string" ? bodyIn.destination.trim().toUpperCase() : "";
    let shipCents = 0;
    let destination: string | null = null;
    let shipSource: string | null = null;
    let shipPending = false;
    if (setMode) {
      const byPrintify = clean.filter((it) => it.printify) as Array<Clean & { printify: Printify }>;
      const byProdigi = clean.filter((it) => !it.printify);
      const lists = byPrintify.map((it) => Object.keys(it.printify.ship));
      if (byProdigi.length) lists.push(await quotedCountries(supabase, byProdigi.map((it) => it.sku)));
      allowedCountries = lists.reduce((acc, l) => acc.filter((c) => l.includes(c))).sort();
      if (destRaw) {
        if (!/^[A-Z]{2}$/.test(destRaw)) return json({ error: "Invalid destination country." }, 400);
        if (!allowedCountries.includes(destRaw)) return json({ error: "These prints can't ship to that country yet. Message Stuart and he'll look into it.", destination: destRaw, allowedCountries }, 422);
        destination = destRaw;
        const mine = printifyShipping(destination, byPrintify);
        const lab = byProdigi.length ? await shippingFor(supabase, destination, byProdigi.map((it) => ({ sku: it.sku, copies: it.copies, attrs: it.attrs }))) : null;
        const s = mine === null || (byProdigi.length && !lab) ? null
          : { cents: mine + (lab?.cents ?? 0), source: !byPrintify.length ? lab!.source : lab ? lab.source + "+printify" : "printify" };
        if (!s) return json({ error: "Shipping to that country couldn't be worked out just now. Please try again in a minute.", destination }, 503);
        shipCents = toDollarUp(s.cents);
        shipSource = s.source;
        allowedCountries = [destination];
      } else if (bodyIn.quoteOnly === true) {
        shipPending = true;
      } else {
        return json({ error: "Choose the country the prints ship to." }, 400);
      }
    } else if (destRaw) {
      if (!/^[A-Z]{2}$/.test(destRaw)) return json({ error: "Invalid destination country." }, 400);
      destination = destRaw;
      const fees = await loadSurcharges(supabase, destination);
      for (const it of clean) {
        const p = products ? products[it.sku] : undefined;
        const free = p ? p.countries : (it.framed ? PAPER_COUNTRIES.filter((c) => FRAMED_COUNTRIES.includes(c)) : PAPER_COUNTRIES);
        if (free.includes(destination)) continue;
        const fee = fees[it.sku];
        if (fee === undefined) return json({ error: `${it.label} can't ship to that country yet. Message Stuart for a quote.`, destination }, 422);
        shipCents += fee * it.copies;
      }
      allowedCountries = [destination];
    }
    if (!allowedCountries.length) return json({ error: "These items can't ship together to any one country. Try ordering them separately." }, 422);

    const params = new URLSearchParams();
    params.append("mode", "payment");
    params.append("success_url", safeReturn(successUrl, "https://stuartsingleton.com/print-success"));
    params.append("cancel_url", safeReturn(cancelUrl, "https://stuartsingleton.com/shop"));
    allowedCountries.forEach((c, i) => params.append(`shipping_address_collection[allowed_countries][${i}]`, c));

    params.append("shipping_options[0][shipping_rate_data][type]", "fixed_amount");
    params.append("shipping_options[0][shipping_rate_data][fixed_amount][amount]", String(shipCents));
    params.append("shipping_options[0][shipping_rate_data][fixed_amount][currency]", "usd");
    params.append("shipping_options[0][shipping_rate_data][display_name]", setMode ? "Standard shipping" : (shipCents ? "Express courier shipping" : "Free shipping"));
    params.append("shipping_options[0][shipping_rate_data][delivery_estimate][minimum][unit]", "business_day");
    params.append("shipping_options[0][shipping_rate_data][delivery_estimate][minimum][value]", "5");
    params.append("shipping_options[0][shipping_rate_data][delivery_estimate][maximum][unit]", "business_day");
    params.append("shipping_options[0][shipping_rate_data][delivery_estimate][maximum][value]", "12");

    const paperCopies = clean.reduce((n, it) => n + (it.paper ? it.copies : 0), 0);
    const pct = bulkPct(paperCopies);
    if (pct) {
      for (const it of clean) {
        if (!it.paper) continue;
        it.unitPrice = Math.round(it.unitPrice * (100 - pct) / 100);
        it.extra = `${pct}% bulk discount (${paperCopies} prints)`;
      }
    }

    if (bodyIn.quoteOnly === true) {
      return json({
        quote: true, pricing: setMode ? "set" : "all-in", bulkPct: pct, paperCopies, destination,
        shippingCents: shipPending ? null : shipCents, shippingSource: shipSource, allowedCountries,
        subtotal: clean.reduce((n, it) => n + it.unitPrice * it.copies, 0),
        amountTotal: clean.reduce((n, it) => n + it.unitPrice * it.copies, 0) + shipCents,
        lines: clean.map((it) => ({ photoId: it.photoId, ...(it.galleryPhotoId ? { galleryPhotoId: it.galleryPhotoId } : {}), sku: it.sku, copies: it.copies, unitPrice: it.unitPrice, label: it.label, name: it.title ?? it.label, description: [it.title ? it.label : "", it.extra].filter(Boolean).join(" · ") })),
      });
    }

    let amountTotal = 0;
    clean.forEach((it, i) => {
      amountTotal += it.unitPrice * it.copies;
      params.append(`line_items[${i}][price_data][currency]`, "usd");
      params.append(`line_items[${i}][price_data][unit_amount]`, String(it.unitPrice));
      params.append(`line_items[${i}][price_data][product_data][name]`, it.title ?? it.label);
      const desc = [it.title ? it.label : "", it.extra].filter(Boolean).join(" · ");
      if (desc) params.append(`line_items[${i}][price_data][product_data][description]`, desc);
      if (it.src) params.append(`line_items[${i}][price_data][product_data][images][0]`, it.src);
      params.append(`line_items[${i}][quantity]`, String(it.copies));
    });

    params.append("metadata[kind]", "print");
    params.append("metadata[order_kind]", clean.length > 1 ? "cart" : "single");
    params.append("metadata[item_count]", String(clean.length));
    params.append("metadata[bulk_pct]", String(pct));
    if (setMode) { params.append("metadata[pricing]", "set"); params.append("metadata[ship_source]", shipSource ?? ""); }
    if (destination) params.append("metadata[destination]", destination);
    if (shipCents) params.append("metadata[ship_cents]", String(shipCents));
    const refPerson = galleryId ? null : await findRef(supabase, req, bodyIn.ref);
    if (refPerson) params.append("metadata[ref]", "1");
    if (galleryId) params.append("metadata[gallery_id]", galleryId);
    amountTotal += shipCents;
    if (clean.length === 1 && !galleryId) {
      const it = clean[0];
      params.append("metadata[photo_id]", String(it.photoId));
      params.append("metadata[sku]", it.sku);
      params.append("metadata[frame_color]", it.frameColor ?? "");
      params.append("metadata[variant]", it.variant);
      params.append("metadata[copies]", String(it.copies));
    }

    const stripeResp = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${stripeKey}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });
    const session = await stripeResp.json();
    if (!stripeResp.ok) return json({ error: "Stripe error", detail: session }, 502);

    const first = clean[0];
    const itemsJson = clean.map((it) => ({
      photo_id: it.photoId, sku: it.sku, frame_color: it.frameColor, variant: it.variant, copies: it.copies, unit_cents: it.unitPrice,
      ...(it.galleryPhotoId ? { gallery_photo_id: it.galleryPhotoId } : {}),
    }));
    const totalCopies = clean.reduce((n, it) => n + it.copies, 0);
    const { error: insertErr } = await supabase.from("print_orders").insert({
      ...(galleryId ? { gallery_id: galleryId } : {}),
      ...(refPerson ? { ref_person: refPerson } : {}),
      photo_id: first.photoId,
      sku: clean.length > 1 ? "MULTI" : first.sku,
      frame_color: clean.length > 1 ? null : first.frameColor,
      copies: totalCopies,
      stripe_session_id: session.id,
      status: "pending",
      amount_total: amountTotal,
      currency: "usd",
      items: itemsJson,
    });
    if (insertErr) console.error("Failed to insert print_order:", insertErr);
    // A gallery order has no legacy metadata fallback in the webhook, so without its row it could
    // be paid and never fulfilled. Refuse to hand out the checkout URL instead.
    if (insertErr && galleryId) return json({ error: "Could not start checkout. Please try again." }, 500);

    return json({ url: session.url });
  } catch (err) {
    return json({ error: String(err) }, 500);
  }
});
