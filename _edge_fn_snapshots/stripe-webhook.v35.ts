import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// stripe-webhook v35 (2026-12-30, Printify posters and postcards): a line whose print_products row has a `printify`
//   value is made by Printify; everything else still goes to Prodigi. One paid order can go to both.
//   * Each printer's order id is saved as soon as it exists (prodigi_order_id, printify_order_id). When the event is
//     resent after a failure, a printer that already has its order is skipped, so nothing is ever printed twice.
//   * Printify: the order is created, then released with send_to_production. A resend after a failed release only
//     releases it. If Printify may have the order but didn't say so, the row stays 'paid' and Stuart is told to look.
//   * The buyer's email goes out once, when every part has been accepted.
// No row has a `printify` value until _sql/2026-12-30-printify-on.sql runs. Until then this is exactly v34.
// Needs _sql/2026-12-30-printify.sql first (columns) and secret PRINTIFY_API_KEY.
// Rollback: run _sql/2026-12-30-printify-off.sql, finish open Printify orders, then redeploy stripe-webhook.v34.ts with verify_jwt:false.
// stripe-webhook v34 (2026-12-28, print check): before anything goes to the lab, print_order_check() says whether each
//   line's print file still shows the picture that was sold. If not, or if it can't answer, the order is saved as 'held',
//   Stuart gets an email, and nothing is sent to Prodigi, the buyer or Meta. Once the files match (or he approves the
//   difference), resending the event from Stripe sends it: 'held' is claimed like 'error'. Everything else is v33.
// Rollback: redeploy _edge_fn_snapshots/stripe-webhook.v33.ts with verify_jwt:false.
// stripe-webhook v33 (2026-11-03): skuLabel() also names posters (GLOBAL-BLP-*). Nothing else changed.
// Rollback: redeploy _edge_fn_snapshots/stripe-webhook.v32.ts with verify_jwt:false.
// stripe-webhook v32 (2026-11-02, canvas launch): skuLabel() names canvas / float canvas in the
//   buyer email instead of printing the raw SKU. Nothing else changed.
// Rollback: redeploy _edge_fn_snapshots/stripe-webhook.v31.ts with verify_jwt:false.
// stripe-webhook v31 (2026-10-20, client gallery prints): print_orders items may carry
//   gallery_photo_id (from create-checkout-session v35). Those print from the client master in the
//   private client-galleries bucket (signed URL), the buyer email shows a signed clean preview, and
//   the order is NOT sent to Meta CAPI. Shop orders take exactly the v30 path.
// Rollback: redeploy _edge_fn_snapshots/stripe-webhook.v30.ts with verify_jwt:false.
// stripe-webhook v30 (2026-10-16): Purchase content_ids are now the catalog's own item ids
//   (<photoId>-<SKU minus "GLOBAL-">, e.g. "14-FAP-8X12") with content_type "product",
//   matching meta-pixel.js v5. Commerce Manager counted 0 catalog events while they arrived
//   as product_group + photo id. Nothing else changed.
// Rollback: redeploy _edge_fn_snapshots/stripe-webhook.v29.ts with verify_jwt:false.
// stripe-webhook v29 (2026-10-14, Meta Conversions API):
//   * After a print order is claimed (paid), sends a server-side Purchase event to Meta
//     pixel 1049528497730577 via the Conversions API. event_id = Stripe session id, so a
//     retry never double counts. content_ids = photo ids (= catalog item_group_id),
//     content_type product_group, value = USD total from print_orders.
//   * user_data is SHA-256 hashed (email, name, city, state, zip, country) per Meta spec.
//   * Needs secret META_CAPI_TOKEN. Missing token = skipped, never blocks fulfilment.
//     Optional META_TEST_EVENT_CODE routes events to Events Manager > Test events.
//   * Failure is logged only. Prodigi, emails and the duplicate guard are unchanged.
//   * The browser pixel no longer fires Purchase (meta-pixel.js), so this is the only source.
// Rollback: redeploy _edge_fn_snapshots/stripe-webhook.v28.ts with verify_jwt:false.

// stripe-webhook v27 (2026-09-24, Shop v2 Phase 0) — three changes, nothing else:
//   1. DUPLICATE GUARD. The order row is claimed atomically (status pending|error -> paid)
//      before Prodigi is called. A Stripe retry or a double delivery finds the row already
//      claimed and stops, so Prodigi can never receive the same order twice.
//   2. ROUTING. Sessions from other stores on this Stripe account (presets: metadata.kind
//      = "pack"; later, gallery credits) are acknowledged and ignored explicitly, instead of
//      falling through to "no shipping address" by accident.
//   3. PRODIGI ATTRIBUTES come from public.print_products (fixed attributes + buyer options),
//      with the v26 rule (framed -> color, else paperType EMA) kept as the fallback.
// Rollback: redeploy _edge_fn_snapshots/stripe-webhook.v26.ts with verify_jwt:false.
// stripe-webhook v24 — MULTI-ITEM fulfilment + backward-compatible single item
// v24 (2026-09-03): Adaptive Pricing is on, so session.currency/amount_total are
//   the BUYER's currency. DB amount_total stays USD (written by create-checkout-
//   session, never overwritten here); emails now append the settled USD figure
//   from session.currency_conversion. No other change from v23.
const PRODIGI_BASE = "https://api.prodigi.com/v4.0";
const PRINTIFY_SHOP = "https://api.printify.com/v1/shops/30258837";
const FROM_EMAIL = "prints@stuartsingleton.com";
const OWNER_EMAIL = Deno.env.get("OWNER_EMAIL") || FROM_EMAIL; // a secret, because this repo is public
const MASTER_SIGNED_URL_TTL = 86400;
const META_PIXEL_ID = "1049528497730577";
const META_GRAPH = "https://graph.facebook.com/v21.0";

async function sha256(v: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Meta normalisation: lowercase, trimmed; city without spaces/punctuation; US zip = 5 digits.
async function metaUserData(email: string | null, name: string | null, addr: Record<string, string> | null): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  const put = async (k: string, v: string | null | undefined) => { const t = (v ?? "").trim().toLowerCase(); if (t) out[k] = [await sha256(t)]; };
  const em = (email ?? "").trim().toLowerCase();
  if (em) { out.em = [await sha256(em)]; out.external_id = [await sha256(em)]; }
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length) await put("fn", parts[0]);
  if (parts.length > 1) await put("ln", parts[parts.length - 1]);
  if (addr) {
    await put("ct", (addr.city ?? "").replace(/[^\p{L}\p{N}]/gu, ""));
    const st = (addr.state ?? "").trim();
    if (st.length === 2) await put("st", st);
    const country = (addr.country ?? "").trim().toLowerCase();
    let zp = (addr.postal_code ?? "").trim().toLowerCase().replace(/\s+/g, "");
    if (country === "us") zp = zp.replace(/[^0-9]/g, "").slice(0, 5);
    await put("zp", zp);
    await put("country", country);
  }
  return out;
}

// Server-side Purchase. Never throws; a Meta outage must not touch fulfilment.
async function sendMetaPurchase(opts: { sessionId: string; items: OrderItem[]; valueUsd: number; email: string | null; name: string | null; addr: Record<string, string> | null }): Promise<void> {
  const token = Deno.env.get("META_CAPI_TOKEN");
  if (!token) { console.log("meta capi skipped: no META_CAPI_TOKEN"); return; }
  try {
    const itemIdOf = (it: OrderItem) => `${it.photo_id}-${String(it.sku).toUpperCase().replace(/^GLOBAL-/, "")}`;
    const ids = [...new Set(opts.items.map(itemIdOf))];
    const payload: Record<string, unknown> = {
      data: [{
        event_name: "Purchase",
        event_time: Math.floor(Date.now() / 1000),
        event_id: opts.sessionId,
        action_source: "website",
        event_source_url: "https://stuartsingleton.com/print-success",
        user_data: await metaUserData(opts.email, opts.name, opts.addr),
        custom_data: {
          currency: "USD", value: Math.round(opts.valueUsd * 100) / 100,
          content_type: "product", content_ids: ids,
          contents: opts.items.map((it) => ({ id: itemIdOf(it), quantity: it.copies })),
          num_items: opts.items.reduce((n, it) => n + it.copies, 0), order_id: opts.sessionId,
        },
      }],
    };
    const test = Deno.env.get("META_TEST_EVENT_CODE");
    if (test) payload.test_event_code = test;
    const resp = await fetch(`${META_GRAPH}/${META_PIXEL_ID}/events?access_token=${encodeURIComponent(token)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(5000),
    });
    const txt = await resp.text();
    if (resp.ok) console.log("meta capi Purchase sent", opts.sessionId, txt.slice(0, 200));
    else console.error("meta capi Purchase failed", resp.status, txt.slice(0, 500));
  } catch (e) { console.error("meta capi threw:", String(e)); }
}

async function verifyStripeSignature(body: string, sigHeader: string, secret: string): Promise<boolean> {
  const parts = sigHeader.split(",").reduce((acc: Record<string, string>, part) => {
    const [k, v] = part.split("="); acc[k] = v; return acc;
  }, {});
  const timestamp = parts["t"]; const sig = parts["v1"];
  if (!timestamp || !sig) return false;
  const payload = `${timestamp}.${body}`;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signatureBuffer = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  const computed = Array.from(new Uint8Array(signatureBuffer)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return computed === sig;
}

function resolveShipping(session: Record<string, unknown>): { name: string | null; address: Record<string, string> | null } {
  const ci = session.collected_information as Record<string, unknown> | undefined;
  const candidates = [
    session.shipping_details as Record<string, unknown> | undefined,
    ci?.shipping_details as Record<string, unknown> | undefined,
    session.shipping as Record<string, unknown> | undefined,
    session.customer_details as Record<string, unknown> | undefined,
  ];
  for (const c of candidates) {
    if (c && c.address) return { name: (c.name as string) ?? null, address: c.address as Record<string, string> };
  }
  return { name: null, address: null };
}

// deno-lint-ignore no-explicit-any
async function resolvePrintAsset(supabase: any, photoId: number | string, publicSrc: string, wantVariant: string): Promise<{ url: string; usedVariant: string; w: number; h: number }> {
  const order = wantVariant === "print-master" ? ["print-master"] : [wantVariant, "print-master"];
  for (const v of order) {
    try {
      const { data: assets, error } = await supabase
        .from("photo_assets").select("variant,bucket,path,width,height,is_print_default,created_at")
        .eq("photo_id", photoId).eq("variant", v)
        .order("is_print_default", { ascending: false }).order("created_at", { ascending: false });
      if (error) { console.error(`resolvePrintAsset(${v}) query error:`, error.message); continue; }
      const a = (assets ?? [])[0] as { bucket: string | null; path: string | null; width: number | null; height: number | null } | undefined;
      if (!a || !a.bucket || !a.path) continue;
      const { data: signed, error: signErr } = await supabase.storage.from(a.bucket as string).createSignedUrl(a.path as string, MASTER_SIGNED_URL_TTL);
      if (signErr || !signed?.signedUrl) { console.error(`resolvePrintAsset(${v}) sign error:`, signErr?.message ?? "no signed url"); continue; }
      return { url: signed.signedUrl, usedVariant: v, w: a.width ?? 0, h: a.height ?? 0 };
    } catch (e) { console.error(`resolvePrintAsset(${v}) threw:`, String(e)); }
  }
  return { url: publicSrc, usedVariant: "public-preview", w: 0, h: 0 };
}

async function sendEmail(to: string, subject: string, html: string): Promise<void> {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key || !to) { console.log("sendEmail skipped:", subject); return; }
  try {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `Stuart Singleton <${FROM_EMAIL}>`, to: [to], subject, html }),
    });
    if (!resp.ok) console.error("Resend send failed:", resp.status, (await resp.text()).slice(0, 500));
  } catch (e) { console.error("Resend send threw:", String(e)); }
}

// ── PRINTIFY ──
type Side = { variant: number; w: number; h: number }; // print area in pixels, bleed included
type Printify = { blueprint: number; provider: number; tall: Side; wide?: Side | null };

// deno-lint-ignore no-explicit-any
async function printifyConfig(supabase: any, sku: string): Promise<Printify | null> {
  const { data, error } = await supabase.from("print_products").select("printify").eq("sku", sku).maybeSingle();
  // Not knowing which printer makes it must stop the order: guessing would send it to the wrong one.
  if (error) throw new Error("print_products.printify: " + error.message);
  return data?.printify ?? null;
}

// Where the photo sits. Printify's scale is the picture's own width over the print area's width, before it is turned.
// The photo always covers the whole area, centered. A sideways photo on a tall-only product is turned a quarter.
function placePhoto(cfg: Printify, w: number, h: number): { variant: number; scale: number; angle: number } {
  const wide = w > h;
  const side = wide && cfg.wide ? cfg.wide : cfg.tall;
  const turn = wide && !cfg.wide;
  const scale = turn ? Math.max(w / h, side.h / side.w) : Math.max(1, (side.h * w) / (side.w * h));
  return { variant: side.variant, scale: Math.ceil(scale * 10000) / 10000, angle: turn ? 90 : 0 };
}

async function printifyCall(method: string, path: string, body?: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  const r = await fetch(`${PRINTIFY_SHOP}/${path}`, {
    method, headers: { Authorization: `Bearer ${Deno.env.get("PRINTIFY_API_KEY")}`, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(45000),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

// Prodigi attributes for a SKU: fixed ones from print_products, plus the buyer's frame colour
// when the product offers one. Falls back to the v26 rule if the table can't be read.
// deno-lint-ignore no-explicit-any
async function prodigiAttributes(supabase: any, sku: string, frameColor: string | null): Promise<Record<string, string>> {
  try {
    const { data, error } = await supabase.from("print_products")
      .select("attributes,option_attributes").eq("sku", sku).maybeSingle();
    if (!error && data) {
      const attrs: Record<string, string> = { ...(data.attributes ?? {}) };
      const colors = (data.option_attributes ?? {}).color as string[] | undefined;
      if (colors && colors.length) attrs.color = frameColor && colors.includes(frameColor) ? frameColor : colors[0];
      return attrs;
    }
    if (error) console.error("print_products lookup error:", error.message);
  } catch (e) { console.error("print_products lookup threw:", String(e)); }
  return sku.startsWith("GLOBAL-CFPM") ? { color: frameColor ?? "black" } : { paperType: "EMA" };
}

function money(cents: number | null | undefined, currency: string): string {
  if (cents == null) return "";
  return `${(cents / 100).toFixed(2)} ${(currency || "usd").toUpperCase()}`;
}
// v32: canvas + float canvas read as words, not SKUs, in the buyer email. Paper and framed
// labels are unchanged ("8×12", "8×12 framed").
function skuLabel(sku: string): string {
  const cards = String(sku).toUpperCase().match(/^PF-POSTCARD-(\d+)$/);
  if (cards) return `Postcards, pack of ${cards[1]}`;
  const m = String(sku).toUpperCase().match(/^GLOBAL-(FAP|CFPM-MOTH|CFPM|CAN|FRA-CAN|BLP)-(\d+)X(\d+)$/);
  if (!m) return sku;
  const kind: Record<string, string> = { "FAP": "", "CFPM": " framed", "CFPM-MOTH": " framed", "CAN": " canvas", "FRA-CAN": " float-framed canvas", "BLP": " poster" };
  return `${m[2]}×${m[3]}${kind[m[1]] ?? ""}`;
}

type OrderItem = { photo_id: number | string | null; sku: string; frame_color: string | null; variant: string; copies: number; gallery_photo_id?: string };

// v31: a client-gallery photo's master (private bucket), signed for Prodigi like resolvePrintAsset.
// No master = empty url, so Prodigi rejects and the existing "Prodigi FAILED" email fires.
// deno-lint-ignore no-explicit-any
async function resolveGalleryAsset(supabase: any, galleryPhotoId: string, heroSoFar: string): Promise<{ url: string; usedVariant: string; hero: string; w: number; h: number }> {
  try {
    const { data: gp } = await supabase.from("client_gallery_photos").select("master_path,clean_path,preview_path,width,height").eq("id", galleryPhotoId).maybeSingle();
    if (!gp?.master_path) { console.error("gallery master missing", galleryPhotoId); return { url: "", usedVariant: "gallery-master MISSING", hero: heroSoFar, w: 0, h: 0 }; }
    const { data: s } = await supabase.storage.from("client-galleries").createSignedUrl(gp.master_path, MASTER_SIGNED_URL_TTL);
    let hero = heroSoFar;
    if (!hero && (gp.clean_path || gp.preview_path)) {
      const { data: h } = await supabase.storage.from("client-galleries").createSignedUrl(gp.clean_path ?? gp.preview_path, 30 * 86400);
      hero = h?.signedUrl ?? "";
    }
    return { url: s?.signedUrl ?? "", usedVariant: s?.signedUrl ? "gallery-master" : "gallery-master SIGN FAILED", hero, w: gp.width ?? 0, h: gp.height ?? 0 };
  } catch (e) {
    console.error("resolveGalleryAsset threw:", String(e));
    return { url: "", usedVariant: "gallery-master ERROR", hero: heroSoFar, w: 0, h: 0 };
  }
}

function buyerEmailHtml(opts: { name: string; items: OrderItem[]; total: string; orderId: string | null; heroSrc: string }): string {
  const rows = opts.items.map((it) =>
    `<tr><td style="color:#888;padding:2px 18px 2px 0">${skuLabel(it.sku)}</td><td>× ${it.copies}</td></tr>`).join("");
  return `<div style="font-family:Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;color:#1a1a1a">
    <h2 style="font-weight:600;letter-spacing:.02em">Your prints are on the way</h2>
    <p>Thanks ${opts.name || ""} — your order is confirmed and headed into production.</p>
    ${opts.heroSrc ? `<img src="${opts.heroSrc}" alt="" style="width:100%;max-width:360px;border:1px solid #e7e4dd;margin:14px 0"/>` : ""}
    <table style="font-size:14px;line-height:1.9">${rows}
      <tr><td style="color:#888;padding:2px 18px 2px 0">Total</td><td>${opts.total}</td></tr>
      ${opts.orderId ? `<tr><td style="color:#888;padding:2px 18px 2px 0">Order</td><td>${opts.orderId}</td></tr>` : ""}
    </table>
    <p style="font-size:13px;color:#666">Produced and shipped by our fulfillment partner. You'll get tracking once it's dispatched. Fine-art prints typically arrive within 5–10 business days.</p>
    <p style="font-size:12px;color:#aaa;margin-top:24px">Stuart Singleton · stuartsingleton.com</p>
  </div>`;
}

function ownerEmailHtml(opts: { name: string; email: string; items: Array<OrderItem & { usedVariant: string }>; total: string; orderId: string | null; address: Record<string, string> }): string {
  const a = opts.address;
  const rows = opts.items.map((it) => {
    const asset = it.usedVariant === "public-preview" ? "web preview (no master)" : `${it.usedVariant} ✓`;
    return `<tr><td style="color:#888;padding:2px 16px 2px 0">${it.sku}${it.frame_color ? " / " + it.frame_color : ""}</td><td>× ${it.copies}</td><td style="color:#888">${asset}</td></tr>`;
  }).join("");
  return `<div style="font-family:Helvetica,Arial,sans-serif;max-width:560px;color:#1a1a1a">
    <h2 style="font-weight:600">New print order 📦 (${opts.items.length} item${opts.items.length > 1 ? "s" : ""})</h2>
    <table style="font-size:14px;line-height:1.9">${rows}</table>
    <table style="font-size:14px;line-height:1.9;margin-top:10px">
      <tr><td style="color:#888;padding-right:18px">Total</td><td>${opts.total}</td></tr>
      <tr><td style="color:#888;padding-right:18px">Printer order</td><td>${opts.orderId || "(see dashboard)"}</td></tr>
      <tr><td style="color:#888;padding-right:18px">Customer</td><td>${opts.name || ""} &lt;${opts.email || ""}&gt;</td></tr>
      <tr><td style="color:#888;padding-right:18px">Ship to</td><td>${[a.line1, a.line2, a.city, a.state, a.postal_code, a.country].filter(Boolean).join(", ")}</td></tr>
    </table>
  </div>`;
}

Deno.serve(async (req: Request) => {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature") ?? "";
  const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "";
  if (webhookSecret) {
    const valid = await verifyStripeSignature(body, sig, webhookSecret);
    if (!valid) return new Response("Invalid signature", { status: 400 });
  }

  let event: Record<string, unknown>;
  try { event = JSON.parse(body); } catch { return new Response("Bad JSON", { status: 400 }); }

  if (event.type !== "checkout.session.completed") {
    return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
  }

  const dataObj = event.data as Record<string, unknown>;
  const sessionObj = dataObj.object as Record<string, unknown>;
  const metadata = (sessionObj.metadata as Record<string, string>) ?? {};
  const sessionId = sessionObj.id as string;
  const paymentIntent = sessionObj.payment_intent as string;
  const customerEmail = sessionObj.customer_details ? (sessionObj.customer_details as Record<string, string>).email : null;
  const amountTotal = (sessionObj.amount_total as number) ?? null;
  const currency = (sessionObj.currency as string) ?? "usd";
  // Adaptive Pricing: the session settles in the buyer's currency; the USD figure lives in currency_conversion.
  const conv = sessionObj.currency_conversion as { amount_total?: number; source_currency?: string } | undefined;
  const totalLabel = money(amountTotal, currency) + (conv && conv.amount_total != null && conv.source_currency && conv.source_currency !== currency
    ? ` (${money(conv.amount_total, conv.source_currency)})` : "");

  const { name: shipName, address: shippingAddr } = resolveShipping(sessionObj);
  console.log("shipping resolved:", JSON.stringify({ shipName, shippingAddr }));

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const ok = (extra: Record<string, unknown> = {}) =>
    new Response(JSON.stringify({ received: true, ...extra }), { headers: { "Content-Type": "application/json" } });

  // ── ROUTING ── only print checkouts are handled here.
  const kind = metadata.kind ?? "";
  if (kind && kind !== "print") {
    console.log("ignored non-print session", sessionId, "kind:", kind);
    return ok({ ignored: kind });
  }

  // ── DUPLICATE GUARD ── claim the row in one UPDATE. Postgres re-checks the WHERE after
  // waiting on the row lock, so two concurrent deliveries cannot both get it.
  const { data: claimed, error: claimErr } = await supabase.from("print_orders").update({
    status: "paid", stripe_payment_intent: paymentIntent, customer_email: customerEmail,
    shipping_address: shippingAddr ?? null, shipping_name: shipName,
  }).eq("stripe_session_id", sessionId).in("status", ["pending", "error", "held"]).select("id");
  if (claimErr) console.error("claim error:", claimErr.message);

  if (!claimed || claimed.length === 0) {
    const { data: existing } = await supabase.from("print_orders")
      .select("id,status,prodigi_order_id").eq("stripe_session_id", sessionId).maybeSingle();
    if (existing) {
      console.log("duplicate delivery skipped", sessionId, "status:", existing.status);
      if (existing.status === "paid") {
        // Claimed by an earlier delivery that never reached "submitted" (e.g. a timeout mid-call).
        // Do NOT retry automatically: it may have reached Prodigi. Tell Stuart instead.
        await sendEmail(OWNER_EMAIL, "⚠️ Print order stuck at PAID — check the printer before resubmitting",
          `<p>Stripe delivered session ${sessionId} again, but an earlier delivery had already claimed it and never finished.</p>
           <p>Check the Prodigi dashboard for merchant reference <b>${sessionId}</b>, and Printify's orders for the same reference if it had posters or postcards. If an order is missing there, set this row's status to <b>error</b> in print_orders and resend the event from Stripe.</p>`);
      }
      return ok({ duplicate: true, status: existing.status });
    }
    if (!metadata.sku) {
      // No order row and no print metadata: not a print checkout (e.g. an old preset session).
      console.log("ignored session with no print order row", sessionId);
      return ok({ ignored: "no_print_order" });
    }
    // Legacy single-item session whose row insert failed at checkout: proceed as v26 did.
    console.warn("no print_orders row; proceeding from metadata (legacy path)", sessionId);
  }

  if (!shippingAddr || !shippingAddr.line1) {
    console.error("No shipping address on session", sessionId);
    await supabase.from("print_orders").update({ status: "error", error_detail: "no_shipping_address" }).eq("stripe_session_id", sessionId);
    return new Response(JSON.stringify({ received: true, warning: "no_shipping_address" }), { headers: { "Content-Type": "application/json" } });
  }

  const { data: orderRow } = await supabase.from("print_orders").select("items,amount_total,currency,prodigi_order_id,printify_order_id").eq("stripe_session_id", sessionId).single();
  let items: OrderItem[] = [];
  if (orderRow?.items && Array.isArray(orderRow.items) && orderRow.items.length) {
    items = orderRow.items.map((it: Record<string, unknown>) => ({
      photo_id: it.photo_id as number, sku: it.sku as string, frame_color: (it.frame_color as string) ?? null,
      variant: (it.variant as string) ?? "print-master", copies: parseInt(String(it.copies ?? 1), 10) || 1,
      ...(typeof it.gallery_photo_id === "string" ? { gallery_photo_id: it.gallery_photo_id } : {}),
    }));
  } else {
    const rawVariant = metadata.variant;
    items = [{
      photo_id: parseInt(metadata.photo_id), sku: metadata.sku, frame_color: metadata.frame_color || null,
      variant: (rawVariant === "bordered" || rawVariant === "alt-crop") ? rawVariant : "print-master",
      copies: parseInt(metadata.copies ?? "1"),
    }];
  }

  const prodigiItems: Array<Record<string, unknown>> = [];
  const emailItems: Array<OrderItem & { usedVariant: string }> = [];
  const printifyItems: Array<Record<string, unknown>> = [];
  const printifyProblems: string[] = [];
  let heroSrc = "";
  for (const it of items) {
    let printUrl = "", usedVariant = "", w = 0, h = 0;
    if (it.gallery_photo_id) {
      // v31: client gallery print. Master lives in the private client-galleries bucket; the email
      // hero is the client's own clean preview (signed 30 days). Never a public URL.
      ({ url: printUrl, usedVariant, hero: heroSrc, w, h } = await resolveGalleryAsset(supabase, it.gallery_photo_id, heroSrc));
    } else {
      const { data: photo } = await supabase.from("photos").select("src").eq("id", it.photo_id).single();
      const publicSrc = photo?.src ?? "";
      if (!heroSrc && publicSrc) heroSrc = publicSrc;
      ({ url: printUrl, usedVariant, w, h } = await resolvePrintAsset(supabase, it.photo_id as number | string, publicSrc, it.variant));
    }
    emailItems.push({ ...it, usedVariant });
    const cfg = await printifyConfig(supabase, it.sku);
    if (cfg) {
      // Without the print file's own size it can't be placed, and the web copy is too small to print.
      if (!printUrl || !w || !h) { printifyProblems.push(`${it.sku}, photo ${it.photo_id ?? it.gallery_photo_id}: no full-size print file with a known width and height`); continue; }
      const at = placePhoto(cfg, w, h);
      printifyItems.push({
        print_provider_id: cfg.provider, blueprint_id: cfg.blueprint, variant_id: at.variant, quantity: it.copies,
        print_areas: { front: [{ src: printUrl, x: 0.5, y: 0.5, scale: at.scale, angle: at.angle }] },
      });
      continue;
    }
    const attributes = await prodigiAttributes(supabase, it.sku, it.frame_color);
    prodigiItems.push({
      merchantReference: `item-${sessionId}-${prodigiItems.length}`,
      sku: it.sku, copies: it.copies, sizing: "fillPrintArea", attributes,
      assets: [{ printArea: "default", url: printUrl }],
    });
  }

  // ── PRINT CHECK ── the last look before the lab, at the files picked just above. No answer counts as a no: a late
  // print beats a wrong one. Client gallery lines print their own files and are left out.
  const toCheck = emailItems.filter((it) => !it.gallery_photo_id).map((it) => ({ photo_id: it.photo_id, variant: it.usedVariant }));
  const { data: wrong, error: checkErr } = toCheck.length ? await supabase.rpc("print_order_check", { p_items: toCheck }) : { data: [], error: null };
  if (checkErr || !Array.isArray(wrong) || wrong.length) {
    const why: Record<string, string> = {
      picture: "the print file shows a different picture", sideways: "the print file is turned sideways", crop: "the print file is cropped differently",
      close: "the print file may be another frame of the same scene", color: "the print file has different color or light", unreadable: "the two pictures could not be compared",
      unchecked: "the files changed and haven't been compared yet", missing: "a file is missing from storage",
    };
    const lines = Array.isArray(wrong) && wrong.length
      ? wrong.map((w: { photo_id: number; title: string | null; why: string }) => `${(w.title ?? "Photo").replace(/[<>&]/g, "")} (#${w.photo_id}): ${why[w.why] ?? w.why}`)
      : ["The check itself didn't answer: " + String(checkErr?.message ?? "no result").replace(/[<>&]/g, "").slice(0, 200)];
    console.error("order held by print check", sessionId, JSON.stringify(lines));
    await supabase.from("print_orders").update({ status: "held", error_detail: ("print check: " + lines.join("; ")).slice(0, 2000) }).eq("stripe_session_id", sessionId);
    await sendEmail(OWNER_EMAIL, "⚠️ Print order HELD: the print file doesn't match the photo",
      `<p>This order is paid, but nothing was sent to the lab.</p><ul>${lines.map((l) => `<li>${l}</li>`).join("")}</ul>
       <p>Total: ${totalLabel}. Reference: <b>${sessionId}</b></p>
       <p>Compare the two at <a href="https://stuartsingleton.com/mr.manager">/mr.manager</a>, Master Review. Put the right file in, or approve the difference if it is on purpose, then resend this event from Stripe and the order goes out.</p>`);
    return ok({ held: true });
  }

  const address: Record<string, string> = {
    line1: shippingAddr.line1 ?? "", postalOrZipCode: shippingAddr.postal_code ?? "",
    countryCode: shippingAddr.country ?? "US", townOrCity: shippingAddr.city ?? "",
  };
  if (shippingAddr.line2 && shippingAddr.line2.trim()) address.line2 = shippingAddr.line2.trim();
  if (shippingAddr.state && shippingAddr.state.trim()) address.stateOrCounty = shippingAddr.state.trim();

  const prodigiOrder = {
    merchantReference: sessionId,
    shippingMethod: "Standard",
    recipient: { name: shipName ?? customerEmail ?? "Customer", email: customerEmail ?? "", address },
    items: prodigiItems,
  };

  const save = (v: Record<string, unknown>) => supabase.from("print_orders").update(v).eq("stripe_session_id", sessionId);
  const failed: Array<{ lab: string; why: string }> = [];
  let prodigiId: string | null = orderRow?.prodigi_order_id ?? null;
  let printifyId: string | null = orderRow?.printify_order_id ?? null;
  let unsure = ""; // set when Printify may have the order but didn't say so

  // A printer that already has its part of this order (an earlier try got that far) is not asked again.
  if (prodigiItems.length && !prodigiId) {
    const prodigiResp = await fetch(`${PRODIGI_BASE}/orders`, {
      method: "POST",
      headers: { "X-API-Key": Deno.env.get("PRODIGI_API_KEY")!, "Content-Type": "application/json" },
      body: JSON.stringify(prodigiOrder),
    });
    const prodigiData = await prodigiResp.json();
    if (!prodigiResp.ok) failed.push({ lab: "Prodigi", why: JSON.stringify(prodigiData) });
    else {
      prodigiId = prodigiData.order?.id ?? prodigiData.id ?? null;
      await save({ prodigi_order_id: prodigiId });
    }
  }

  if (printifyProblems.length) failed.push({ lab: "Printify", why: printifyProblems.join("; ") });
  else if (printifyItems.length) {
    if (!Deno.env.get("PRINTIFY_API_KEY")) failed.push({ lab: "Printify", why: "PRINTIFY_API_KEY is not set" });
    else {
      if (!printifyId) {
        const [first, ...rest] = (shipName ?? "Customer").trim().split(/\s+/);
        try {
          const r = await printifyCall("POST", "orders.json", {
            external_id: sessionId, label: sessionId.slice(-12), line_items: printifyItems, shipping_method: 1, send_shipping_notification: false,
            address_to: {
              first_name: first || "Customer", last_name: rest.join(" ") || first || "Customer", email: customerEmail ?? FROM_EMAIL, phone: "",
              country: shippingAddr.country ?? "US", region: shippingAddr.state ?? "", address1: shippingAddr.line1, address2: shippingAddr.line2 ?? "",
              city: shippingAddr.city ?? "", zip: shippingAddr.postal_code ?? "",
            },
          });
          if (r.status < 300 && typeof r.data.id === "string") {
            printifyId = r.data.id;
            const { error } = await save({ printify_order_id: printifyId });
            if (error) unsure = `order ${printifyId} was made but its number could not be saved`;
          } else if (r.status >= 400 && r.status < 500 && r.status !== 408) failed.push({ lab: "Printify", why: JSON.stringify(r.data) });
          else unsure = `Printify answered ${r.status}`;
        } catch (e) { unsure = String(e); }
      }
      if (printifyId && !unsure) {
        // Release it for printing. On a resend it may already be released, so look first.
        try {
          const now = orderRow?.printify_order_id ? await printifyCall("GET", `orders/${printifyId}.json`) : null;
          const st = now ? String(now.data.status ?? "") : "on-hold";
          if (now && now.status >= 300) failed.push({ lab: "Printify", why: `order ${printifyId} could not be read (${now.status})` });
          else if (/^cancel/.test(st)) failed.push({ lab: "Printify", why: `order ${printifyId} was canceled there` });
          else if (["on-hold", "pending", "payment-not-received"].includes(st)) {
            const r = await printifyCall("POST", `orders/${printifyId}/send_to_production.json`);
            if (r.status >= 300) failed.push({ lab: "Printify", why: `order ${printifyId} is there but wasn't released for printing: ${JSON.stringify(r.data)}` });
          }
        } catch (e) { failed.push({ lab: "Printify", why: `order ${printifyId} is there but wasn't released for printing: ${String(e)}` }); }
      }
    }
  }

  const orderId = [prodigiId, printifyId].filter(Boolean).join(" and ") || null;
  const why = failed.map((f) => `${f.lab}: ${f.why}`).join("\n");
  if (unsure) {
    // Leave the row at 'paid' so a resend can't order twice, and have Stuart look.
    console.error("printify unsure", sessionId, unsure, why);
    await save({ error_detail: `printify unsure: ${unsure}\n${why}`.slice(0, 2000) });
    await sendEmail(OWNER_EMAIL, "⚠️ Print order PAID, but check Printify",
      `<p>Printify didn't clearly answer for this order (${unsure.replace(/[<>&]/g, " ").slice(0, 300)}), so it may or may not have it.</p>
       <p>Look in Printify's orders for reference <b>${sessionId}</b>. If it's there, send it to production there. If not, set this row's status to <b>error</b> in print_orders and resend the event from Stripe.</p>
       ${prodigiId ? `<p>The Prodigi part went through (${prodigiId}) and won't be ordered again.</p>` : ""}
       ${why ? `<p>This also failed:</p><pre style="font-size:12px;white-space:pre-wrap">${why.replace(/[<>&]/g, " ").slice(0, 1400)}</pre>` : ""}`);
  } else if (failed.length) {
    console.error("order failed:", sessionId, why);
    await save({ status: "error", error_detail: why.slice(0, 2000) });
    await sendEmail(OWNER_EMAIL, `⚠️ Print order PAID but ${failed.map((f) => f.lab).join(" and ")} FAILED`,
      `<p>Session ${sessionId} was paid, but not every part of it could be ordered.</p><pre style="font-size:12px;white-space:pre-wrap">${why.replace(/[<>&]/g, " ").slice(0, 1400)}</pre>
       <p>${orderId ? `Already ordered: ${orderId}. That part won't be ordered twice. ` : ""}Once it's fixed, resend this event from Stripe and the rest goes out.</p>`);
  } else {
    await save({ status: "submitted", error_detail: null });
    const total = totalLabel;
    if (customerEmail) {
      await sendEmail(customerEmail, "Your prints are on the way — Stuart Singleton",
        buyerEmailHtml({ name: shipName ?? "", items, total, orderId, heroSrc }));
    }
    await sendEmail(OWNER_EMAIL, `New print order — ${total}`,
      ownerEmailHtml({ name: shipName ?? "", email: customerEmail ?? "", items: emailItems, total, orderId, address: shippingAddr }));
  }

  // ── META CONVERSIONS API ── the customer paid whatever Prodigi said, so report the sale.
  // USD value: print_orders.amount_total (written in USD at checkout); else Stripe's USD figure.
  const usdCents = (orderRow?.amount_total != null && (orderRow?.currency ?? "usd") === "usd")
    ? orderRow.amount_total
    : (conv?.source_currency === "usd" && conv.amount_total != null ? conv.amount_total : (currency === "usd" ? amountTotal : null));
  // v31: client-gallery orders are private (Decision 241) and their photos aren't catalog items,
  // so they are never reported to Meta.
  const isGalleryOrder = items.some((it) => it.gallery_photo_id) || !!metadata.gallery_id;
  if (isGalleryOrder) {
    console.log("meta capi skipped: client gallery order", sessionId);
  } else if (usdCents != null) {
    await sendMetaPurchase({ sessionId, items, valueUsd: usdCents / 100, email: customerEmail, name: shipName, addr: shippingAddr });
  } else console.warn("meta capi skipped: no USD total for", sessionId);

  return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
});
