import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// casein-list v1 (2026-12-28): the Casein mailing list at stuartsingleton.com/music/beats.
//   POST { action:"subscribe", email, website? (honeypot) }  -> stores it, emails a confirm link
//   POST { action:"confirm"|"unsubscribe", token }           -> from the button at /music/beats/list
//   POST ?u=<token>                                          -> one-click unsubscribe from the mail app
//   POST { action:"notice", record_id } + x-job-token        -> emails one new release, once per person,
//                                                               and only if casein_notices.approved_at is set
// Only confirmed addresses get release emails. The browser never learns whether an address is on the list.

const SITE = "https://stuartsingleton.com";
const PAGE = `${SITE}/music/beats/list`;
const FROM = "Casein <casein@stuartsingleton.com>";
const REPLY_TO = "hello@stuartsingleton.com";
const DAILY_TRIES = 200;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const wrap = (inner: string, foot: string) => `<div style="background:#dfe5df;padding:32px 16px"><div style="font-family:Helvetica,Arial,sans-serif;max-width:480px;margin:0 auto;color:#1c241d;font-size:16px;line-height:1.5">
<p style="font-size:14px;font-weight:700;margin:0 0 20px">Beats by Casein</p>${inner}
<p style="font-size:12px;color:#566157;border-top:1px solid #b3beb4;margin:32px 0 0;padding-top:14px">${foot}</p></div></div>`;
const button = (href: string, label: string) => `<p style="margin:24px 0"><a href="${href}" style="background:#1c241d;color:#f1f5f1;text-decoration:none;padding:13px 22px;font-size:15px;font-weight:700;display:inline-block">${label}</a></p>`;
const h1 = (t: string) => `<h1 style="font-weight:700;letter-spacing:-.03em;font-size:34px;line-height:1.08;margin:0 0 12px">${esc(t)}</h1>`;

async function resend(path: string, body: unknown, key?: string): Promise<boolean> {
  const k = Deno.env.get("RESEND_API_KEY");
  if (!k) { console.error("RESEND_API_KEY not set"); return false; }
  const r = await fetch(`https://api.resend.com/${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${k}`, "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) }, body: JSON.stringify(body),
  }).catch((e) => { console.error("resend threw", String(e)); return null; });
  if (!r || !r.ok) { console.error("resend failed", r?.status, r ? (await r.text()).slice(0, 300) : ""); return false; }
  return true;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method === "GET") { // some mail apps open the unsubscribe address instead of posting to it
    const t = new URL(req.url).searchParams.get("u") ?? "";
    return Response.redirect(UUID.test(t) ? `${PAGE}?a=unsubscribe&t=${t}` : `${SITE}/music/beats`, 302);
  }
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const now = () => new Date().toISOString();
  const unsubscribe = (token: string) => sb.from("casein_subscribers").update({ unsubscribed_at: now() }).eq("token", token);
  try {
    const u = new URL(req.url).searchParams.get("u");
    if (u) {
      if (UUID.test(u)) { const { error } = await unsubscribe(u); if (error) throw error; }
      return json({ ok: true });
    }
    const body = await req.json().catch(() => ({}));

    if (body.action === "confirm" || body.action === "unsubscribe") {
      const token = String(body.token ?? "");
      if (!UUID.test(token)) return json({ error: "This link is incomplete. Open it again from the email." }, 400);
      if (body.action === "unsubscribe") { const { error } = await unsubscribe(token); if (error) throw error; return json({ ok: true }); }
      const { data, error } = await sb.from("casein_subscribers").update({ confirmed_at: now() }).eq("token", token).is("unsubscribed_at", null).select("id");
      if (error) throw error;
      return data?.length ? json({ ok: true }) : json({ error: "This link has expired. Sign up again on the Beats page." }, 404);
    }

    if (body.action === "notice") {
      const { data: t } = await sb.from("app_job_tokens").select("token").eq("name", "casein-list").maybeSingle();
      if (!t?.token || req.headers.get("x-job-token") !== t.token) return json({ error: "forbidden" }, 403);
      const { data: n, error } = await sb.from("casein_notices").select("*").eq("record_id", Number(body.record_id)).maybeSingle();
      if (error) throw error;
      if (!n) return json({ error: "No notice for that record." }, 404);
      if (!n.approved_at) return json({ error: "Stuart hasn't approved this email." }, 409);
      if (n.sent_at) return json({ ok: true, sent: 0, note: "already sent" });
      const url = `${SITE}/music/beats#${n.slug}`, img = `${SITE}/music/covers/${n.record_id}.webp`;
      let sent = 0, after = "00000000-0000-0000-0000-000000000000";
      while (true) {
        const { data: subs, error: e1 } = await sb.from("casein_subscribers").select("id,email,token").not("confirmed_at", "is", null).is("unsubscribed_at", null).gt("id", after).order("id").limit(100);
        if (e1) throw e1;
        if (!subs?.length) break;
        after = subs[subs.length - 1].id;
        const { data: had, error: e2 } = await sb.from("casein_sends").select("subscriber_id").eq("record_id", n.record_id).in("subscriber_id", subs.map((s) => s.id));
        if (e2) throw e2;
        const skip = new Set((had ?? []).map((h) => h.subscriber_id)), todo = subs.filter((s) => !skip.has(s.id));
        if (!todo.length) continue;
        // Marked first: a crash in between costs someone one email instead of sending it twice.
        const marks = todo.map((s) => ({ record_id: n.record_id, subscriber_id: s.id }));
        const { error: e3 } = await sb.from("casein_sends").insert(marks);
        if (e3) throw e3;
        const ok = await resend("emails/batch", todo.map((s) => {
          const stop = `${PAGE}?a=unsubscribe&t=${s.token}`;
          return { from: FROM, reply_to: REPLY_TO, to: [s.email], subject: `New on the wall: ${n.title}`,
            html: wrap(`${h1(n.title)}<p style="margin:0 0 18px">${esc(n.artist)}. ${esc(n.line)}</p><a href="${url}"><img src="${img}" width="480" alt="${esc(n.title)} cover" style="width:100%;height:auto;display:block;border:0"></a>${button(url, "Play it")}`,
              `You asked for this at stuartsingleton.com/music/beats. <a href="${stop}" style="color:#566157">Unsubscribe</a>`),
            text: `${n.title} by ${n.artist}\n\n${n.line}\n\nPlay it: ${url}\n\nYou asked for this at stuartsingleton.com/music/beats. Unsubscribe: ${stop}`,
            headers: { "List-Unsubscribe": `<${Deno.env.get("SUPABASE_URL")}/functions/v1/casein-list?u=${s.token}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } };
        }), `casein-${n.record_id}-${todo[0].id}-${todo.length}`);
        if (!ok) {
          await sb.from("casein_sends").delete().eq("record_id", n.record_id).in("subscriber_id", todo.map((s) => s.id));
          return json({ error: "Some emails didn't send. Run it again: nobody gets it twice.", sent }, 502);
        }
        sent += todo.length;
      }
      const { error: e4 } = await sb.from("casein_notices").update({ sent_at: now() }).eq("record_id", n.record_id);
      if (e4) throw e4;
      return json({ ok: true, sent });
    }

    if (body.action !== "subscribe") return json({ error: "Unknown action." }, 400);
    if (body.website) return json({ ok: true }); // honeypot
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i.test(email) || email.length > 254) return json({ error: "Enter a valid email address." }, 400);
    // The first x-forwarded-for entry is whatever the caller typed, so it is never the key.
    const ip = req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") ?? "").split(",").pop()!.trim() || "none";
    const over = async (key: string, max: number, secs: number) => (await sb.rpc("rate_hit", { p_key: `casein-list:${key}`, p_max: max, p_secs: secs })).data === false;
    if (await over(ip, 10, 3600)) return json({ error: "Too many tries. Wait an hour and try again." }, 429);
    if (await over("all", DAILY_TRIES, 86400)) return json({ error: "Too many sign-ups today. Try again tomorrow." }, 429);
    if (await over(`to:${email}`, 3, 86400)) return json({ ok: true }); // one address gets three confirm emails a day at most
    const { data: row, error: e0 } = await sb.from("casein_subscribers").select("*").eq("email", email).maybeSingle();
    if (e0) throw e0;
    const live = row && !row.unsubscribed_at;
    if (live && row.confirmed_at) return json({ ok: true });
    const recent = row?.confirm_sent_at && Date.now() - Date.parse(row.confirm_sent_at) < 600_000;
    const { data: saved, error } = await sb.from("casein_subscribers").upsert({ email, unsubscribed_at: null, confirmed_at: null }, { onConflict: "email" }).select("id,token").single();
    if (error) throw error;
    if (recent) return json({ ok: true });
    const link = `${PAGE}?a=confirm&t=${saved.token}`;
    const ok = await resend("emails", { from: FROM, reply_to: REPLY_TO, to: [email], subject: "Confirm your email for new Casein releases",
      html: wrap(`${h1("Confirm your email")}<p style="margin:0">Tap below and I'll email you when a new CD goes on the wall.</p>${button(link, "Confirm")}`, "If you didn't ask for this, ignore it and you won't hear from me."),
      text: `Confirm your email and I'll email you when a new CD goes on the wall.\n\n${link}\n\nIf you didn't ask for this, ignore it and you won't hear from me.` });
    if (!ok) return json({ error: "Couldn't send the email. Check the address and try again." }, 502);
    await sb.from("casein_subscribers").update({ confirm_sent_at: now() }).eq("id", saved.id);
    return json({ ok: true });
  } catch (e) {
    console.error("casein-list", e instanceof Error ? e.message : JSON.stringify(e));
    return json({ error: "Something went wrong. Try again." }, 500);
  }
});
