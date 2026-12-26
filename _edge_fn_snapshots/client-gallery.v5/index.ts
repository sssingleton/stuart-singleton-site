import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { giveBack, ipKey, takeTry } from "./_limit.ts";

// client-gallery v5 (2026-12-26): 40 wrong gallery codes per visitor every 15 minutes, then 429.
//   Right codes never count. Rollback: redeploy client-gallery.v4.ts with verify_jwt:false.

// client-gallery v4 (2026-10-26): EDIT REQUESTS. Client asks for small edits on unlocked photos
//   (request_edit / pay_edit / cancel_edit). `free_edits` per gallery are free, then `edit_price_cents`
//   each via Stripe (kind=gallery, order kind=edits). Stuart gets an email per request; admin_edit_done
//   (admin JWT) emails the client when the edited version is up. view returns `edits` and labels
//   edited versions (parent_photo_id) with their original's number.
// client-gallery v3 (2026-10-26): ADMIN PREVIEW. body.preview=true + an admin's Supabase JWT in
//   Authorization opens the gallery even while it's a draft (or expired). Preview is read-only: only
//   view/quote run; unlock/checkout/claim/download refuse with 403. Each photo also carries a signed
//   `clean` URL so the page can simulate unlocking on screen. Without preview=true nothing changes:
//   a draft is still the same 404 for everyone, including Stuart.
// client-gallery v2 (2026-10-20): unlocked photos use the clean preview in the grid too.
// client-gallery v1 (2026-10-20, Shop v2 Phase 2) — the ONLY public door into a client gallery.
// Every request carries slug + code; nothing is served without both. Tables and the
// `client-galleries` bucket are admin-only under RLS, so this function (service role) is the gate.
//
// actions:
//   view      → gallery meta, allowance, photos with signed URLs (watermarked proof while locked,
//               clean preview once unlocked). Also reconciles pending extra-unlock orders with Stripe,
//               so a buyer who closed the tab before returning still gets their credits.
//   unlock    → spend allowance on photo ids (atomic RPC client_gallery_unlock, per-gallery lock).
//   download  → short-lived signed URLs for UNLOCKED masters only.
//   checkout  → Stripe Checkout for extra unlocks (metadata.kind = "gallery"; both existing
//               webhooks ignore that kind). The chosen photos ride on the order row.
//   claim     → on return from Stripe: verify the session with Stripe, mark paid once, unlock.
// verify_jwt: false (public). Decision 241: client photos are never public, never in feeds.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const VIEW_TTL = 3600;       // proof/preview URLs: 1 hour (page re-fetches on focus after that)
const DOWNLOAD_TTL = 900;    // master download URLs: 15 minutes
const BUCKET = "client-galleries";
const SITE = "https://stuartsingleton.com";

type Gallery = {
  id: string; slug: string; access_code: string; title: string; client_name: string | null; client_email: string | null;
  free_edits: number; edit_price_cents: number;
  shoot_date: string | null; included_unlocks: number; bonus_unlocks: number;
  extra_unlock_cents: number; bundle_size: number; bundle_cents: number;
  expires_at: string | null; is_active: boolean;
};

function sameCode(a: string, b: string): boolean {
  const x = a.trim().toUpperCase(), y = b.trim().toUpperCase();
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return d === 0;
}

// Price for n extra credits, and how many credits that actually buys. Bundles of B at a flat
// price; leftovers at the single price but never more than a bundle (then you get the bundle).
export function priceCredits(n: number, g: Pick<Gallery, "extra_unlock_cents" | "bundle_size" | "bundle_cents">) {
  const B = g.bundle_size, each = g.extra_unlock_cents, bundle = g.bundle_cents;
  const full = Math.floor(n / B), rest = n % B;
  const restCost = rest * each;
  if (rest && restCost >= bundle) return { credits: (full + 1) * B, cents: (full + 1) * bundle };
  return { credits: n, cents: full * bundle + restCost };
}

const EDIT_OPTIONS: Record<string, string> = {
  bw: "Black and white", brighter: "Brighter", darker: "Darker", warmer: "Warmer", cooler: "Cooler",
  crop: "Crop", remove: "Remove something", other: "Other",
};
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

async function sendMail(to: string, subject: string, html: string) {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key || !to) return;
  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: "Stuart Singleton <prints@stuartsingleton.com>", to: [to], subject, html }),
  }).catch((e) => console.error("resend", String(e)));
}

// Photo number as the client sees it (originals numbered in order; an edit shares its original's number).
async function photoNumber(sb: SupabaseClient, g: Gallery, photoId: string): Promise<number | null> {
  const { data } = await sb.from("client_gallery_photos").select("id,parent_photo_id").eq("gallery_id", g.id).order("position").order("created_at");
  const originals = (data ?? []).filter((p: { parent_photo_id: string | null }) => !p.parent_photo_id);
  const me = (data ?? []).find((p: { id: string }) => p.id === photoId) as { id: string; parent_photo_id: string | null } | undefined;
  const target = me?.parent_photo_id ?? photoId;
  const i = originals.findIndex((p: { id: string }) => p.id === target);
  return i >= 0 ? i + 1 : null;
}

async function notifyEditRequest(sb: SupabaseClient, g: Gallery, reqIds: string[], paidNote: string) {
  const { data: reqs } = await sb.from("client_gallery_edit_requests").select("id,photo_id,options,note").in("id", reqIds);
  for (const r of reqs ?? []) {
    const n = await photoNumber(sb, g, r.photo_id);
    const opts = (r.options ?? []).map((o: string) => EDIT_OPTIONS[o] ?? o).join(", ") || "(none picked)";
    await sendMail("stuartssingleton@gmail.com", `Edit request: ${g.client_name ?? g.slug}, photo ${n ?? "?"}`,
      `<p><b>${esc(g.client_name ?? g.slug)}</b> asked for an edit in <b>${esc(g.title)}</b> (${paidNote}).</p>
       <p>Photo ${n ?? "?"}<br>Changes: ${esc(opts)}${r.note ? `<br>Note: ${esc(r.note)}` : ""}</p>
       <p>Upload the edited version in <a href="${SITE}/mr.manager/galleries#g=${g.id}">mr.manager → Client Galleries</a>.</p>`);
  }
}

async function editSummary(sb: SupabaseClient, g: Gallery) {
  const { data } = await sb.from("client_gallery_edit_requests")
    .select("id,photo_id,options,note,paid,status,result_photo_id,created_at,done_at").eq("gallery_id", g.id).neq("status", "cancelled").order("created_at");
  const reqs = data ?? [];
  const usedFree = reqs.filter((r: { paid: boolean }) => !r.paid).length;
  return {
    free: g.free_edits, used_free: usedFree, free_left: Math.max(0, g.free_edits - usedFree), price_cents: g.edit_price_cents,
    requests: reqs.map((r: Record<string, unknown>) => ({ id: r.id, photo_id: r.photo_id, options: r.options, note: r.note, paid: r.paid, status: r.status, result_photo_id: r.result_photo_id, created_at: r.created_at })),
  };
}

// Stripe Checkout for one unpaid edit request.
async function editCheckout(sb: SupabaseClient, g: Gallery, reqId: string) {
  const n = (await sb.from("client_gallery_edit_requests").select("photo_id").eq("id", reqId).single()).data?.photo_id;
  const num = n ? await photoNumber(sb, g, n) : null;
  const back = `${SITE}/g/${g.slug}?code=${encodeURIComponent(g.access_code)}`;
  const p = new URLSearchParams();
  p.append("mode", "payment");
  p.append("success_url", `${back}&session_id={CHECKOUT_SESSION_ID}`);
  p.append("cancel_url", back);
  p.append("line_items[0][price_data][currency]", "usd");
  p.append("line_items[0][price_data][unit_amount]", String(g.edit_price_cents));
  p.append("line_items[0][price_data][product_data][name]", `Photo edit${num ? ` · photo ${num}` : ""} · ${g.title}`);
  p.append("line_items[0][quantity]", "1");
  p.append("metadata[kind]", "gallery");
  p.append("metadata[gallery_id]", g.id);
  p.append("metadata[order_kind]", "edits");
  p.append("payment_intent_data[metadata][kind]", "gallery");
  p.append("payment_intent_data[description]", `Gallery edit: ${g.slug}`);
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) throw new Error("STRIPE_SECRET_KEY not set");
  const r = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" }, body: p.toString(),
  });
  const s = await r.json();
  if (!r.ok) throw new Error("stripe: " + (s?.error?.message ?? r.status));
  const { data: o, error } = await sb.from("client_gallery_orders").insert({
    gallery_id: g.id, stripe_session_id: s.id, kind: "edits", credits: 0, amount_total: g.edit_price_cents, edit_request_ids: [reqId], status: "pending",
  }).select("id").single();
  if (error) throw error;
  await sb.from("client_gallery_edit_requests").update({ order_id: o.id }).eq("id", reqId);
  return s.url as string;
}

// True only for a valid, unexpired Supabase session whose user has the admin role.
async function isAdmin(sb: SupabaseClient, req: Request): Promise<boolean> {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token || token.split(".").length !== 3) return false;
  try {
    const { data, error } = await sb.auth.getUser(token);
    if (error || !data?.user) return false;
    const { data: role } = await sb.from("user_roles").select("role").eq("user_id", data.user.id).eq("role", "admin").maybeSingle();
    return !!role;
  } catch { return false; }
}

async function loadGallery(sb: SupabaseClient, slug: unknown, code: unknown, preview: boolean): Promise<Gallery | Response> {
  if (typeof slug !== "string" || typeof code !== "string" || !slug || !code) return json({ error: "not found" }, 404);
  const { data } = await sb.from("client_galleries").select("*").eq("slug", slug.toLowerCase()).maybeSingle();
  // Same 404 for wrong slug, wrong code, or unpublished: nothing to enumerate. Admin preview skips is_active.
  if (!data || (!data.is_active && !preview) || !sameCode(code, data.access_code)) return json({ error: "not found" }, 404);
  return data as Gallery;
}

const expired = (g: Gallery) => !!g.expires_at && new Date(g.expires_at).getTime() < Date.now();

async function allowance(sb: SupabaseClient, g: Gallery) {
  const { data: paid } = await sb.from("client_gallery_orders").select("credits").eq("gallery_id", g.id).eq("status", "paid");
  const purchased = (paid ?? []).reduce((n: number, o: { credits: number }) => n + o.credits, 0);
  const { count } = await sb.from("client_gallery_unlocks").select("id", { count: "exact", head: true })
    .eq("gallery_id", g.id).eq("source", "allowance");
  const total = g.included_unlocks + g.bonus_unlocks + purchased;
  const used = count ?? 0;
  return { included: g.included_unlocks, bonus: g.bonus_unlocks, purchased, total, used, remaining: Math.max(0, total - used) };
}

async function stripeSession(id: string) {
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) throw new Error("STRIPE_SECRET_KEY not set");
  const r = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${key}` },
  });
  const s = await r.json();
  if (!r.ok) throw new Error(`stripe ${r.status}: ${JSON.stringify(s).slice(0, 300)}`);
  return s as Record<string, unknown>;
}

// Mark an order paid exactly once (pending → paid), then spend its credits on its chosen photos.
async function settleOrder(sb: SupabaseClient, g: Gallery, order: { id: string; stripe_session_id: string; photo_ids: string[]; kind?: string; edit_request_ids?: string[] }) {
  const s = await stripeSession(order.stripe_session_id);
  const meta = (s.metadata as Record<string, string>) ?? {};
  if (meta.kind !== "gallery" || meta.gallery_id !== g.id) return { status: "mismatch" };
  const ps = s.payment_status as string;
  if (ps === "paid" || ps === "no_payment_required") {
    const email = (s.customer_details as Record<string, string> | null)?.email ?? null;
    const { data: claimed } = await sb.from("client_gallery_orders")
      .update({ status: "paid", paid_at: new Date().toISOString(), customer_email: email })
      .eq("id", order.id).eq("status", "pending").select("id");
    if (claimed && claimed.length && order.kind === "edits") {
      const ids = order.edit_request_ids ?? [];
      if (ids.length) {
        await sb.from("client_gallery_edit_requests").update({ status: "open", paid: true }).in("id", ids).eq("status", "pending_payment");
        notifyEditRequest(sb, g, ids, `paid $${((s.amount_total as number ?? 0) / 100).toFixed(2)}`).catch(() => {});
      }
    } else if (claimed && claimed.length) {
      if (order.photo_ids?.length) {
        const { data: res } = await sb.rpc("client_gallery_unlock", { p_gallery: g.id, p_photos: order.photo_ids, p_order: order.id });
        console.log("gallery order settled", order.id, JSON.stringify(res));
      }
      notifyOwner(g, s, order).catch(() => {});
    }
    return { status: "paid", kind: order.kind ?? "unlocks" };
  }
  if (s.status === "expired") {
    await sb.from("client_gallery_orders").update({ status: "expired" }).eq("id", order.id).eq("status", "pending");
    return { status: "expired" };
  }
  return { status: "pending" };
}

async function notifyOwner(g: Gallery, s: Record<string, unknown>, order: { id: string }) {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return;
  const total = ((s.amount_total as number) ?? 0) / 100;
  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "Stuart Singleton <prints@stuartsingleton.com>",
      to: ["stuartssingleton@gmail.com"],
      subject: `Gallery extras: ${g.client_name ?? g.slug} ($${total.toFixed(2)})`,
      html: `<p>${g.client_name ?? g.slug} bought extra photos in <b>${g.title}</b>.</p><p>Total: $${total.toFixed(2)}<br>Order: ${order.id}<br>Gallery: ${SITE}/g/${g.slug}</p>`,
    }),
  }).catch(() => {});
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let preview = false;
  const adminAction = String(body.action ?? "") === "admin_edit_done";
  if (adminAction) {
    if (!(await isAdmin(sb, req))) return json({ error: "admin only" }, 401);
  } else if (body.preview === true) {
    if (!(await isAdmin(sb, req))) return json({ error: "preview needs admin sign-in", preview_denied: true }, 401);
    preview = true;
  }
  const key = await ipKey(req, "client-gallery");
  if (!(await takeTry(sb, key, 40, 900))) return json({ error: "Too many tries. Wait 15 minutes and try again." }, 429);
  const gOrRes = await loadGallery(sb, body.slug, body.code, preview || adminAction);
  if (gOrRes instanceof Response) return gOrRes;
  await giveBack(sb, key);
  const g = gOrRes;
  const action = String(body.action ?? "view");

  try {
    if (preview && action !== "view" && action !== "quote") return json({ error: "off in preview", preview: true }, 403);

    // ── ADMIN: edit delivered → email the client (if the gallery has their email) ──
    if (adminAction) {
      const rid = String(body.request_id ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(rid)) return json({ error: "no request" }, 404);
      const { data: r } = await sb.from("client_gallery_edit_requests").select("id,photo_id,status").eq("id", rid).eq("gallery_id", g.id).maybeSingle();
      if (!r) return json({ error: "no request" }, 404);
      if (!g.client_email || !g.is_active) return json({ emailed: false });
      const n = await photoNumber(sb, g, r.photo_id);
      const first = (g.client_name ?? "").trim().split(/\s+/)[0];
      await sendMail(g.client_email, `Your edited photo is ready`,
        `<div style="font-family:Helvetica,Arial,sans-serif;max-width:520px;color:#1a1a1a"><p>Hi${first ? " " + esc(first) : ""},</p>
         <p>The edit you asked for on photo ${n ?? ""} is ready in your gallery, next to the original.</p>
         <p><a href="${SITE}/g/${g.slug}?code=${encodeURIComponent(g.access_code)}" style="background:#1a1a1a;color:#fff;text-decoration:none;padding:12px 20px;display:inline-block">Open your gallery</a></p>
         <p style="color:#888;font-size:12px">Stuart Singleton · stuartsingleton.com</p></div>`);
      return json({ emailed: true });
    }
    if (expired(g) && action !== "view") return json({ error: "expired" }, 410);

    // ── VIEW ──
    if (action === "view") {
      const firstName = (g.client_name ?? "").trim().split(/\s+/)[0] || null;
      const base = {
        title: g.title, client: firstName, shoot_date: g.shoot_date, expires_at: g.expires_at,
        pricing: { each_cents: g.extra_unlock_cents, bundle_size: g.bundle_size, bundle_cents: g.bundle_cents },
      };
      if (expired(g) && !preview) return json({ ...base, expired: true, photos: [] }, 410);

      // Reconcile recent pending orders (tab closed before returning from Stripe). Not in preview.
      const since = new Date(Date.now() - 3 * 86400_000).toISOString();
      const { data: pending } = await sb.from("client_gallery_orders").select("id,stripe_session_id,photo_ids,kind,edit_request_ids")
        .eq("gallery_id", g.id).eq("status", "pending").gte("created_at", since).not("stripe_session_id", "is", null).limit(5);
      for (const o of preview ? [] : pending ?? []) { try { await settleOrder(sb, g, o); } catch (e) { console.error("reconcile", o.id, String(e)); } }

      const { data: photos } = await sb.from("client_gallery_photos")
        .select("id,position,filename,width,height,preview_path,thumb_path,clean_path,parent_photo_id")
        .eq("gallery_id", g.id).order("position").order("created_at");
      const { data: unl } = await sb.from("client_gallery_unlocks").select("photo_id").eq("gallery_id", g.id);
      const unlocked = new Set((unl ?? []).map((u: { photo_id: string }) => u.photo_id));
      const list = photos ?? [];
      // Locked: watermarked thumb + watermarked proof. Unlocked: the clean preview for both.
      const paths: string[] = [];
      for (const p of list) {
        const clean = unlocked.has(p.id) && p.clean_path;
        paths.push(clean ? p.clean_path : p.thumb_path);
        paths.push(clean ? p.clean_path : p.preview_path);
      }
      // Preview only: a third URL per photo, the clean preview, so the page can simulate unlocking.
      if (preview) for (const p of list) paths.push(p.clean_path ?? p.preview_path);
      const signed = paths.length ? (await sb.storage.from(BUCKET).createSignedUrls(paths, VIEW_TTL)).data ?? [] : [];
      const url = (i: number) => (signed[i] as { signedUrl?: string } | undefined)?.signedUrl ?? null;
      // Originals are numbered 1..N in order; an edited version carries its original's number.
      const num: Record<string, number> = {};
      let k = 0;
      for (const p of list) if (!p.parent_photo_id) num[p.id] = ++k;
      return json({
        ...base,
        ...(preview ? { preview: true, is_active: g.is_active, expired: expired(g) } : {}),
        allowance: await allowance(sb, g),
        edits: await editSummary(sb, g),
        photos: list.map((p, i) => ({
          id: p.id, n: p.parent_photo_id ? (num[p.parent_photo_id] ?? 0) : num[p.id], edit: !!p.parent_photo_id,
          w: p.width, h: p.height, unlocked: unlocked.has(p.id),
          thumb: url(i * 2), large: url(i * 2 + 1),
          ...(preview ? { clean: url(list.length * 2 + i) } : {}),
        })),
      });
    }

    // ── UNLOCK ──
    if (action === "unlock") {
      const ids = Array.isArray(body.photo_ids) ? (body.photo_ids as unknown[]).filter((x) => typeof x === "string").slice(0, 200) as string[] : [];
      if (!ids.length) return json({ error: "photo_ids required" }, 400);
      const { data, error } = await sb.rpc("client_gallery_unlock", { p_gallery: g.id, p_photos: ids, p_order: null });
      if (error) throw error;
      const r = data as { ok: boolean };
      return json(r, r.ok ? 200 : 409);
    }

    // ── DOWNLOAD ──
    if (action === "download") {
      const ids = Array.isArray(body.photo_ids) ? (body.photo_ids as unknown[]).filter((x) => typeof x === "string").slice(0, 200) as string[] : [];
      let q = sb.from("client_gallery_unlocks").select("photo_id, client_gallery_photos!inner(id,position,filename,master_path)").eq("gallery_id", g.id);
      if (ids.length) q = q.in("photo_id", ids);
      const { data, error } = await q;
      if (error) throw error;
      const rows = (data ?? []) as unknown as Array<{ client_gallery_photos: { id: string; position: number; filename: string | null; master_path: string } }>;
      const out = [];
      for (const r of rows) {
        const p = r.client_gallery_photos;
        const ext = (/\.(jpe?g|png|tiff?|webp)$/i.exec(p.master_path)?.[1] ?? "jpg").toLowerCase();
        const name = p.filename && /\.[a-z0-9]{2,5}$/i.test(p.filename) ? p.filename : `${g.slug}-${String(p.position + 1).padStart(2, "0")}.${ext}`;
        const { data: s } = await sb.storage.from(BUCKET).createSignedUrl(p.master_path, DOWNLOAD_TTL, { download: name });
        if (s?.signedUrl) out.push({ id: p.id, name, url: s.signedUrl });
      }
      return json({ files: out });
    }

    // ── CHECKOUT (extra unlocks) ──
    if (action === "checkout") {
      const ids = Array.isArray(body.photo_ids) ? (body.photo_ids as unknown[]).filter((x) => typeof x === "string").slice(0, 200) as string[] : [];
      // Only count photos that are real, in this gallery, and still locked.
      let wanted: string[] = [];
      if (ids.length) {
        const { data: ph } = await sb.from("client_gallery_photos").select("id").eq("gallery_id", g.id).in("id", ids);
        const { data: un } = await sb.from("client_gallery_unlocks").select("photo_id").eq("gallery_id", g.id).in("photo_id", ids);
        const done = new Set((un ?? []).map((u: { photo_id: string }) => u.photo_id));
        wanted = (ph ?? []).map((p: { id: string }) => p.id).filter((id: string) => !done.has(id));
      }
      const a = await allowance(sb, g);
      const need = Math.max(0, wanted.length - a.remaining);
      const asked = Math.max(0, Math.min(500, parseInt(String(body.credits ?? 0), 10) || 0));
      const n = Math.max(need, asked);
      if (n < 1) return json({ error: "nothing to buy", remaining: a.remaining }, 400);
      const { credits, cents } = priceCredits(n, g);

      const back = `${SITE}/g/${g.slug}?code=${encodeURIComponent(g.access_code)}`;
      const p = new URLSearchParams();
      p.append("mode", "payment");
      p.append("success_url", `${back}&session_id={CHECKOUT_SESSION_ID}`);
      p.append("cancel_url", back);
      p.append("line_items[0][price_data][currency]", "usd");
      p.append("line_items[0][price_data][unit_amount]", String(cents));
      p.append("line_items[0][price_data][product_data][name]", `${credits} more photo${credits > 1 ? "s" : ""} · ${g.title}`);
      p.append("line_items[0][price_data][product_data][description]", `Full-resolution downloads from your private gallery`);
      p.append("line_items[0][quantity]", "1");
      p.append("metadata[kind]", "gallery");
      p.append("metadata[gallery_id]", g.id);
      p.append("metadata[credits]", String(credits));
      p.append("payment_intent_data[metadata][kind]", "gallery");
      p.append("payment_intent_data[description]", `Gallery extras: ${g.slug} (${credits})`);
      const key = Deno.env.get("STRIPE_SECRET_KEY");
      if (!key) throw new Error("STRIPE_SECRET_KEY not set");
      const r = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: p.toString(),
      });
      const s = await r.json();
      if (!r.ok) return json({ error: "stripe error", detail: s?.error?.message ?? null }, 502);
      const { error: insErr } = await sb.from("client_gallery_orders").insert({
        gallery_id: g.id, stripe_session_id: s.id, credits, amount_total: cents, photo_ids: wanted, status: "pending",
      });
      if (insErr) throw insErr;
      return json({ url: s.url, credits, cents });
    }

    // ── CLAIM (return from Stripe) ──
    if (action === "claim") {
      const sid = body.session_id;
      if (typeof sid !== "string" || !sid.startsWith("cs_")) return json({ error: "session_id required" }, 400);
      const { data: o } = await sb.from("client_gallery_orders").select("id,stripe_session_id,photo_ids,status,kind,edit_request_ids")
        .eq("gallery_id", g.id).eq("stripe_session_id", sid).maybeSingle();
      if (!o) return json({ status: "unknown" }, 404);
      if (o.status !== "pending") return json({ status: o.status, kind: o.kind });
      return json(await settleOrder(sb, g, o));
    }

    // ── EDIT REQUESTS ──
    if (action === "request_edit") {
      const photoId = String(body.photo_id ?? "");
      const options = (Array.isArray(body.options) ? body.options : []).map(String).filter((o) => o in EDIT_OPTIONS).slice(0, 8);
      const note = typeof body.note === "string" ? body.note.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 1000) : "";
      if (!/^[0-9a-f-]{36}$/i.test(photoId)) return json({ error: "Photo not found." }, 400);
      if (!options.length && !note) return json({ error: "Pick a change or add a note." }, 400);
      const { data, error } = await sb.rpc("client_gallery_request_edit", { p_gallery: g.id, p_photo: photoId, p_options: options, p_note: note });
      if (error) throw error;
      const r = data as { ok: boolean; id: string; free: boolean; error?: string; free_left: number };
      if (!r.ok) return json({ error: r.error === "locked" ? "Unlock this photo before asking for an edit." : "Photo not found." }, 400);
      if (r.free || g.edit_price_cents === 0) {
        if (!r.free) await sb.from("client_gallery_edit_requests").update({ status: "open" }).eq("id", r.id);
        notifyEditRequest(sb, g, [r.id], r.free ? "free edit" : "no charge").catch(() => {});
        return json({ status: "open", id: r.id, free_left: r.free_left });
      }
      return json({ status: "pending_payment", id: r.id, url: await editCheckout(sb, g, r.id) });
    }
    if (action === "pay_edit" || action === "cancel_edit") {
      const rid = String(body.request_id ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(rid)) return json({ error: "nothing to do" }, 400);
      const { data: r } = await sb.from("client_gallery_edit_requests").select("id,status").eq("id", rid).eq("gallery_id", g.id).maybeSingle();
      if (!r || r.status !== "pending_payment") return json({ error: "nothing to do" }, 400);
      if (action === "cancel_edit") {
        await sb.from("client_gallery_edit_requests").update({ status: "cancelled" }).eq("id", rid).eq("status", "pending_payment");
        return json({ status: "cancelled" });
      }
      return json({ url: await editCheckout(sb, g, rid) });
    }

    // ── QUOTE (price preview for the buy panel, no side effects) ──
    if (action === "quote") {
      const n = Math.max(1, Math.min(500, parseInt(String(body.credits ?? 1), 10) || 1));
      return json(priceCredits(n, g));
    }

    return json({ error: "unknown action" }, 400);
  } catch (e) {
    console.error("client-gallery", action, String(e));
    return json({ error: "server error" }, 500);
  }
});
