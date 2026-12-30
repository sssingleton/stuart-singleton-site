import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// printify-shipping v1 (2026-12-30): Printify calls this when an order changes or ships. It saves the tracking number
// and emails the buyer once, like prodigi-shipping-callback does for Prodigi, and tells Stuart when an order is stuck.
//   * The call must carry Printify's signature (X-Pfy-Signature, HMAC-SHA256 of the body with PRINTIFY_WEBHOOK_SECRET).
//   * Only the order id is taken from it. Status and tracking are read back from Printify.
//   * An order can also have a Prodigi parcel. That one keeps the row's own tracking columns; Printify's always goes in
//     print_orders.printify_tracking, so each parcel gets its own email.
// Deploy with verify_jwt:false. Needs _sql/2026-12-30-printify.sql and the secrets PRINTIFY_API_KEY,
// PRINTIFY_WEBHOOK_SECRET and OWNER_EMAIL (where warnings go).
const FROM_EMAIL = "prints@stuartsingleton.com";
const PRINTIFY_SHOP = "https://api.printify.com/v1/shops/30258837";
const STUCK = ["has-issues", "canceled", "cancelled", "payment-not-received"];

const ok = (extra: Record<string, unknown> = {}) => new Response(JSON.stringify({ received: true, ...extra }), { headers: { "Content-Type": "application/json" } });
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

async function signed(body: string, header: string, secret: string): Promise<boolean> {
  const hex = header.replace(/^sha256=/i, "");
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16)), new TextEncoder().encode(body));
}

async function sendEmail(to: string, subject: string, html: string): Promise<boolean> {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key || !to) return false;
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `Stuart Singleton <${FROM_EMAIL}>`, to: [to], subject, html }),
    });
    if (!r.ok) console.error("Resend failed:", r.status, (await r.text()).slice(0, 300));
    return r.ok;
  } catch (e) { console.error("Resend threw:", String(e)); return false; }
}

type Parcel = { carrier: string | null; number: string; url: string | null };
function parcels(order: Record<string, unknown>): Parcel[] {
  return ((order.shipments as Record<string, unknown>[]) ?? []).filter((s) => typeof s?.number === "string" && s.number).map((s) => ({
    number: s.number as string, carrier: typeof s.carrier === "string" ? s.carrier.toUpperCase() : null,
    url: typeof s.url === "string" && /^https?:\/\//i.test(s.url) ? s.url : null,
  }));
}

function trackingEmail(name: string, list: Parcel[], photoSrc: string | null): string {
  const rows = list.map((p) => `<tr><td style="color:#888;padding-right:18px">${esc(p.carrier ?? "Tracking")}</td><td>${p.url ? `<a href="${esc(p.url)}" style="color:#1a1a1a">${esc(p.number)}</a>` : esc(p.number)}</td></tr>`).join("");
  return `<div style="font-family:Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;color:#1a1a1a">
    <h2 style="font-weight:600;letter-spacing:.02em">Your print has shipped</h2>
    <p>Good news${name ? ", " + esc(name) : ""}. Your order is on its way.</p>
    ${photoSrc ? `<img src="${esc(photoSrc)}" alt="" style="width:100%;max-width:360px;border:1px solid #e7e4dd;margin:14px 0"/>` : ""}
    <table style="font-size:14px;line-height:1.9">${rows}</table>
    <p style="font-size:12px;color:#aaa;margin-top:24px">Stuart Singleton · stuartsingleton.com</p>
  </div>`;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  const secret = Deno.env.get("PRINTIFY_WEBHOOK_SECRET"), apiKey = Deno.env.get("PRINTIFY_API_KEY"), owner = Deno.env.get("OWNER_EMAIL");
  if (!secret || !apiKey || !owner) return new Response("not configured", { status: 500 });
  const body = await req.text();
  if (!(await signed(body, req.headers.get("x-pfy-signature") ?? "", secret))) return new Response("bad signature", { status: 401 });

  let id = "";
  try { id = String(JSON.parse(body)?.resource?.id ?? ""); } catch { /* no id */ }
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return ok({ ignored: "no order id" });

  const r = await fetch(`${PRINTIFY_SHOP}/orders/${id}.json`, { headers: { Authorization: `Bearer ${apiKey}` } });
  if (r.status === 404) return ok({ ignored: "unknown order" });
  if (!r.ok) { console.error("printify lookup failed", r.status); return new Response("lookup failed", { status: 502 }); }
  const order = await r.json() as Record<string, unknown>;

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: row, error } = await supabase.from("print_orders").select("*").eq("printify_order_id", id).maybeSingle();
  if (error) { console.error("print_orders lookup failed:", error.message); return new Response("lookup failed", { status: 500 }); }
  if (!row) return ok({ ignored: "not a shop order" });

  const was = (row.printify_tracking ?? {}) as { status?: string; parcels?: Parcel[]; emailed?: string[] };
  const status = String(order.status ?? ""), list = parcels(order);
  const emailed = was.emailed ?? [];
  const fresh = list.filter((p) => !emailed.includes(p.number));
  const save = (v: Record<string, unknown>) => supabase.from("print_orders").update(v).eq("id", row.id);

  const change: Record<string, unknown> = { printify_tracking: { status, parcels: list, emailed } };
  if (list.length && !row.prodigi_order_id) {
    Object.assign(change, { tracking_number: list[0].number, tracking_url: list[0].url, carrier: list[0].carrier, status: "shipped" });
    if (!row.shipped_at) change.shipped_at = new Date().toISOString();
  }
  const { error: saveErr } = await save(change);
  if (saveErr) { console.error("save failed:", saveErr.message); return new Response("save failed", { status: 500 }); }

  if (STUCK.includes(status) && was.status !== status) {
    await sendEmail(owner, `⚠️ Printify order ${status.replace(/-/g, " ")}`,
      `<p>Printify says order ${esc(id)} is <b>${esc(status)}</b>. It's paid for on the site (reference ${esc(String(row.stripe_session_id))}). Open it in Printify to see what it needs.</p>`);
  }
  if (fresh.length && row.customer_email) {
    const { data: p } = row.photo_id != null ? await supabase.from("photos").select("src").eq("id", row.photo_id).maybeSingle() : { data: null };
    if (await sendEmail(row.customer_email, "Your print has shipped — Stuart Singleton", trackingEmail(row.shipping_name ?? "", fresh, p?.src ?? null))) {
      await save({ printify_tracking: { status, parcels: list, emailed: [...emailed, ...fresh.map((x) => x.number)] }, ...(row.prodigi_order_id ? {} : { tracking_email_sent_at: new Date().toISOString() }) });
    } else await sendEmail(owner, "⚠️ Tracking email failed to send", `<p>Printify order ${esc(id)} shipped (${esc(fresh.map((x) => x.number).join(", "))}) but the buyer's email failed. Check Resend.</p>`);
  }
  return ok();
});
