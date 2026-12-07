// agent-photos v3 — the private door between Supabase and the agent photo library
// Worker (photos.stuartsingleton.com, repo 137-lofi-mcp/photos).
//
// Auth: header x-agent-token = app_job_tokens.token where name = 'agent-photos'.
// verify_jwt: false (token checked here). Body: JSON { action, ... }.
//
// Actions
//   catalog          -> photos with "MCP License" on (photos.agent_library, not hidden), with safe
//                       metadata only, plus the license tiers. Near-home photos get a broad area only.
//   master_url {id}  -> 10-minute signed URL of the private print master (ticked photos only).
//   checkout {...}   -> Stripe Checkout for one license. The price comes from public.license_tiers
//                       (set by Stuart in /mr.manager), never from the caller; a tier with no price
//                       is refused. metadata.kind = agent_photo, so the shop's
//                       stripe-webhook ignores these sessions (it only handles kind=print).
//   session_status   -> paid or not, for a session this function created (kind=agent_photo).
//   expire_session   -> close an unpaid agent_photo checkout (after tests).
//   notify_request   -> email Stuart about a "request a photo" from an agent.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const TIER_IDS = ["single_use", "standard", "extended"];
const OWNER_EMAIL = "stuartssingleton@gmail.com";
const MASTER_TTL = 600;

const json = (d: unknown, s = 200) =>
  new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json" } });

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

function sameToken(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// Broad area for anything near home. Tennessee photos never get a street, venue or landmark.
function safeLocation(p: any, geoSource: string | null) {
  const src = geoSource ?? "";
  if (src === "area-brentwood") return { location: "Brentwood, Tennessee", near_home: true };
  if (src.startsWith("area-") || p.region === "Tennessee") return { location: "Nashville area, Tennessee", near_home: true };
  const parts: string[] = [];
  for (const v of [p.landmark, p.place, p.region, p.country]) {
    const s = (v ?? "").trim();
    if (s && !parts.some((x) => x.toLowerCase() === s.toLowerCase())) parts.push(s);
  }
  return { location: parts.join(", ") || null, near_home: false };
}

async function stripe(path: string, init?: { method?: string; body?: URLSearchParams }) {
  const key = Deno.env.get("AGENT_STRIPE_SECRET_KEY") || Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) throw new Error("STRIPE_SECRET_KEY not set");
  const r = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: init?.method ?? "GET",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: init?.body?.toString(),
  });
  const s = await r.json();
  if (!r.ok) throw new Error("stripe: " + (s?.error?.message ?? r.status));
  return s;
}

async function sendMail(subject: string, html: string) {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return false;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: "Stuart Singleton <prints@stuartsingleton.com>", to: [OWNER_EMAIL], subject, html }),
  }).catch(() => null);
  return !!r?.ok;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const tok = req.headers.get("x-agent-token") ?? "";
  const t = await sb.from("app_job_tokens").select("token").eq("name", "agent-photos").maybeSingle();
  if (!tok || !t.data || !sameToken(tok, t.data.token)) return json({ error: "not allowed" }, 403);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "expected JSON" }, 400); }

  try {
    switch (body?.action) {
      case "catalog": {
        const { data: photos, error } = await sb.from("photos")
          .select("id,src,title,description,place,region,country,landmark,camera,captured_at,img_w,img_h")
          .eq("agent_library", true).eq("hidden", false).order("id");
        if (error) throw error;
        const ids = (photos ?? []).map((p: any) => p.id);
        const none = ids.length ? ids : [0];
        const [tags, geo, assets] = await Promise.all([
          sb.from("photo_smart_tags").select("photo_id,color_names,dominant_color,subjects,setting,mood,light,style,keywords,series,people_count,orientation,summary").in("photo_id", none),
          sb.from("photo_geo").select("photo_id,source").in("photo_id", none),
          sb.from("photo_assets").select("photo_id,variant,width,height,is_print_default").in("photo_id", none).eq("variant", "print-master"),
        ]);
        const tagBy = new Map((tags.data ?? []).map((r: any) => [r.photo_id, r]));
        const geoBy = new Map((geo.data ?? []).map((r: any) => [r.photo_id, r.source]));
        const masterBy = new Map<number, any>();
        for (const a of assets.data ?? []) {
          const cur = masterBy.get(a.photo_id);
          if (!cur || a.is_print_default || (a.width ?? 0) > (cur.width ?? 0)) masterBy.set(a.photo_id, a);
        }
        const rows = (photos ?? []).map((p: any) => {
          const st: any = tagBy.get(p.id) ?? {};
          const m = masterBy.get(p.id);
          const loc = safeLocation(p, geoBy.get(p.id) ?? null);
          return {
            id: p.id,
            title: p.title,
            description: p.description,
            location: loc.location,
            near_home: loc.near_home,
            country: p.country,
            camera: p.camera,
            captured_month: p.captured_at ? String(p.captured_at).slice(0, 7) : null,
            web_src: p.src,
            web_w: p.img_w, web_h: p.img_h,
            full_w: m?.width ?? null, full_h: m?.height ?? null,
            has_master: !!m,
            orientation: st.orientation ?? null,
            colors: st.color_names ?? [], dominant_color: st.dominant_color ?? null,
            subjects: st.subjects ?? [], setting: st.setting ?? [], mood: st.mood ?? [], light: st.light ?? [],
            style: st.style ?? [], keywords: st.keywords ?? [], series: st.series ?? [],
            people_count: st.people_count ?? null, summary: st.summary ?? null,
            release_status: (st.people_count ?? 0) > 0 ? "people in photo, no model release" : "no people; no release needed",
          };
        });
        const tiersRes = await sb.from("license_tiers").select("tier,label,summary,terms,price_cents,active,sort").order("sort");
        return json({ photos: rows, tiers: tiersRes.error ? [] : tiersRes.data, generated_at: new Date().toISOString() });
      }

      case "master_url": {
        const id = Number(body.id);
        const { data: p } = await sb.from("photos").select("id").eq("id", id).eq("agent_library", true).eq("hidden", false).maybeSingle();
        if (!p) return json({ error: "not in library" }, 404);
        const { data: as } = await sb.from("photo_assets").select("bucket,path,width,height,is_print_default").eq("photo_id", id).eq("variant", "print-master");
        const best = (as ?? []).sort((a: any, b: any) => Number(b.is_print_default) - Number(a.is_print_default) || (b.width ?? 0) - (a.width ?? 0))[0];
        if (!best) return json({ url: null });
        const { data: s, error } = await sb.storage.from(best.bucket || "photos-masters").createSignedUrl(best.path, MASTER_TTL);
        if (error) throw error;
        return json({ url: s.signedUrl, width: best.width, height: best.height });
      }

      case "checkout": {
        const tier = String(body.tier);
        if (!TIER_IDS.includes(tier)) return json({ error: "bad tier" }, 400);
        const { data: t } = await sb.from("license_tiers").select("label,price_cents,active").eq("tier", tier).maybeSingle();
        if (!t || !t.active) return json({ error: "tier not offered" }, 409);
        if (!t.price_cents) return json({ error: "price not set" }, 409);
        const price = { cents: t.price_cents as number, label: `${t.label} license` };
        const id = Number(body.photo_id);
        const { data: p } = await sb.from("photos").select("id,title").eq("id", id).eq("agent_library", true).eq("hidden", false).maybeSingle();
        if (!p) return json({ error: "not in library" }, 404);
        const licenseId = String(body.license_id ?? "").slice(0, 40);
        if (!/^SSP-\d{4}-\d{6}$/.test(licenseId)) return json({ error: "bad license_id" }, 400);
        const q = new URLSearchParams();
        q.append("mode", "payment");
        q.append("success_url", String(body.success_url));
        q.append("cancel_url", String(body.cancel_url));
        q.append("client_reference_id", licenseId);
        q.append("line_items[0][price_data][currency]", "usd");
        q.append("line_items[0][price_data][unit_amount]", String(price.cents));
        q.append("line_items[0][price_data][product_data][name]", `${price.label} · ${p.title ?? "Photo #" + id} (#${id})`);
        q.append("line_items[0][price_data][product_data][description]", `License ${licenseId} for ${String(body.licensee ?? "").slice(0, 120)}`);
        q.append("line_items[0][quantity]", "1");
        q.append("metadata[kind]", "agent_photo");
        q.append("metadata[license_id]", licenseId);
        q.append("metadata[photo_id]", String(id));
        q.append("metadata[tier]", tier);
        if (body.test === true) {
          q.append("metadata[test]", "1");
          q.append("allow_promotion_codes", "true"); // test licenses only (admin is_test keys): lets Stuart use a one-time 100% off code
        }
        q.append("payment_intent_data[metadata][kind]", "agent_photo");
        q.append("payment_intent_data[description]", `Agent photo license ${licenseId}`);
        const s = await stripe("checkout/sessions", { method: "POST", body: q });
        return json({ url: s.url, session_id: s.id, amount_cents: price.cents });
      }

      case "session_status": {
        const sid = String(body.session_id ?? "");
        if (!/^cs_[A-Za-z0-9_]+$/.test(sid)) return json({ error: "bad session" }, 400);
        const s = await stripe(`checkout/sessions/${encodeURIComponent(sid)}`);
        if (s?.metadata?.kind !== "agent_photo") return json({ error: "not an agent photo session" }, 404);
        const paid = s.payment_status === "paid" || s.payment_status === "no_payment_required";
        return json({
          paid, status: s.status, amount_total: s.amount_total, currency: s.currency,
          license_id: s.metadata.license_id, photo_id: Number(s.metadata.photo_id), tier: s.metadata.tier,
          email: s.customer_details?.email ?? null, name: s.customer_details?.name ?? null,
        });
      }

      case "expire_session": {
        // Closes an unpaid agent-photo checkout (used after tests so no live payment link is left open).
        const sid = String(body.session_id ?? "");
        if (!/^cs_[A-Za-z0-9_]+$/.test(sid)) return json({ error: "bad session" }, 400);
        const s = await stripe(`checkout/sessions/${encodeURIComponent(sid)}`);
        if (s?.metadata?.kind !== "agent_photo") return json({ error: "not an agent photo session" }, 404);
        if (s.status !== "open") return json({ status: s.status });
        const e = await stripe(`checkout/sessions/${encodeURIComponent(sid)}/expire`, { method: "POST", body: new URLSearchParams() });
        return json({ status: e.status });
      }

      case "notify_request": {
        const d = (k: string) => esc(String(body[k] ?? "").slice(0, 2000));
        const ok = await sendMail(`Photo request from an agent: ${String(body.description ?? "").slice(0, 60)}`,
          `<p>An agent asked for a photo you may not have in the library yet.</p>
           <p><b>Wants:</b> ${d("description")}<br><b>Use:</b> ${d("intended_use")}<br><b>Budget:</b> ${d("budget")}<br>
           <b>Needed by:</b> ${d("deadline")}<br><b>Contact:</b> ${d("contact")}<br><b>From:</b> ${d("agent")}</p>
           <p>Request ${d("request_id")}. Reply to the contact directly; nothing was charged.</p>`);
        return json({ emailed: ok });
      }

      default:
        return json({ error: "unknown action" }, 400);
    }
  } catch (e) {
    console.error("agent-photos", String(e));
    return json({ error: "server error" }, 500);
  }
});
