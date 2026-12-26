import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { safeReturn } from "./_return.ts";

// create-preset-checkout v6 (2026-12-26): Stripe only returns buyers to our own sites (_return.ts); any
// other address becomes the presets storefront. Rollback: redeploy create-preset-checkout.v5.ts.

// create-preset-checkout v5 (2026-09-10): $5/pack, promotion codes allowed (IG rewards,
// launch codes, $0 test orders), and the return URL carries the Checkout session id so
// the storefront can unlock the pack instantly via preset-order-status.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

// Locked pricing (cents). Keep in sync with SINGLE_PRICE in src/hooks/useCheckout.ts.
const SINGLE_PRICE_CENTS = 500;

function withSessionId(url: string): string {
  if (url.includes("{CHECKOUT_SESSION_ID}")) return url;
  return url + (url.includes("?") ? "&" : "?") + "session_id={CHECKOUT_SESSION_ID}";
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const { packId, successUrl, cancelUrl } = await req.json();
    if (!successUrl || !cancelUrl) return json({ error: "successUrl and cancelUrl are required" }, 400);
    if (!packId) return json({ error: "packId is required" }, 400);

    const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeKey) throw new Error("STRIPE_SECRET_KEY not set");

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: pack, error: packErr } = await supabase
      .from("packs").select("id, name, cover_image_url, is_active").eq("id", packId).maybeSingle();
    if (packErr || !pack) return json({ error: "Pack not found" }, 404);
    if (!pack.is_active) return json({ error: "This pack is not available for purchase" }, 403);

    const params = new URLSearchParams();
    params.append("mode", "payment");
    params.append("success_url", withSessionId(safeReturn(successUrl, "https://stuarts-presets.stuartsingleton.com/?purchase=success")));
    params.append("cancel_url", safeReturn(cancelUrl, "https://stuarts-presets.stuartsingleton.com/?purchase=cancelled"));
    params.append("allow_promotion_codes", "true");
    params.append("line_items[0][price_data][currency]", "usd");
    params.append("line_items[0][price_data][unit_amount]", String(SINGLE_PRICE_CENTS));
    params.append("line_items[0][price_data][product_data][name]", `${pack.name} — Lightroom Preset Pack`);
    if (pack.cover_image_url) {
      params.append("line_items[0][price_data][product_data][images][0]", pack.cover_image_url);
    }
    params.append("line_items[0][quantity]", "1");
    params.append("metadata[kind]", "pack");
    params.append("metadata[pack_id]", pack.id);

    const stripeResp = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${stripeKey}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });
    const session = await stripeResp.json();
    if (!stripeResp.ok) return json({ error: "Stripe error", detail: session }, 502);

    const { error: insertErr } = await supabase.from("preset_orders").insert({
      kind: "pack", pack_id: pack.id, stripe_session_id: session.id, status: "pending",
      amount_total: SINGLE_PRICE_CENTS, currency: "usd",
    });
    if (insertErr) console.error("Failed to insert preset_order:", insertErr);

    return json({ url: session.url });
  } catch (err) {
    return json({ error: String(err) }, 500);
  }
});
