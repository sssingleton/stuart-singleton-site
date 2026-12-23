import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// conversation-list v1 (2026-12-23): mailing list for stuartsingleton.com/conversations.
//   POST { action:"subscribe", email, slug|null, all, website? (honeypot) } -> stores it, emails a confirm link
//   POST { action:"confirm"|"unsubscribe", token }                          -> from the buttons on the site
//   POST ?u=<token>                                                         -> one-click unsubscribe from the mail app
//   POST { action:"release" } + x-job-token                                 -> hourly cron: emails each newly opened post once
// Only confirmed addresses get release emails. The browser never learns whether an address is on the list.

const SITE = "https://stuartsingleton.com";
const FROM = "Stuart Singleton <conversations@stuartsingleton.com>";
const REPLY_TO = "hello@stuartsingleton.com";
const DAILY_CONFIRMS = 200;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const wrap = (inner: string, foot: string) => `<div style="background:#E4E0D6;padding:32px 16px"><div style="font-family:Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;color:#1D1B18;font-size:16px;line-height:1.5">
<p style="font-size:13px;font-weight:700;margin:0 0 22px">Conversations by Stuart Singleton</p>${inner}
<p style="font-size:12px;color:#6C665D;border-top:1px solid #B4AEA2;margin:32px 0 0;padding-top:14px">${foot}</p></div></div>`;
const button = (href: string, label: string) => `<p style="margin:24px 0"><a href="${href}" style="background:#1D1B18;color:#E4E0D6;text-decoration:none;padding:13px 22px;font-size:15px;font-weight:600;display:inline-block">${label}</a></p>`;
const h1 = (t: string) => `<h1 style="font-family:Georgia,serif;font-weight:400;color:#962033;font-size:34px;line-height:1.08;margin:0 0 14px">${esc(t)}</h1>`;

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
    return Response.redirect(`${SITE}/conversations${UUID.test(t) ? `/unsubscribe?t=${t}` : ""}`, 302);
  }
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const now = () => new Date().toISOString();
  const unsubscribe = (token: string) => sb.from("conversation_subscribers").update({ unsubscribed_at: now(), all_posts: false, slugs: [] }).eq("token", token);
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
      const { data, error } = await sb.from("conversation_subscribers").update({ confirmed_at: now() }).eq("token", token).is("unsubscribed_at", null).select("id");
      if (error) throw error;
      return data?.length ? json({ ok: true }) : json({ error: "This link has expired. Sign up again on the site." }, 404);
    }

    if (body.action === "release") {
      const { data: t } = await sb.from("app_job_tokens").select("token").eq("name", "conversations-release").maybeSingle();
      if (!t?.token || req.headers.get("x-job-token") !== t.token) return json({ error: "forbidden" }, 403);
      const { data: posts, error } = await sb.from("conversations").select("slug,title,teaser,read_min").eq("approved", true).eq("listed", true).lte("release_at", now()).is("notified_at", null).order("release_at");
      if (error) throw error;
      const report: Record<string, number> = {};
      for (const p of posts ?? []) {
        let sent = 0, failed = false, after = "00000000-0000-0000-0000-000000000000";
        while (!failed) {
          const { data: subs, error: e1 } = await sb.from("conversation_subscribers").select("id,email,token").not("confirmed_at", "is", null).is("unsubscribed_at", null)
            .or(`all_posts.eq.true,slugs.cs.{${p.slug}}`).gt("id", after).order("id").limit(100);
          if (e1) throw e1;
          if (!subs?.length) break;
          after = subs[subs.length - 1].id;
          const { data: had, error: e2 } = await sb.from("conversation_sends").select("subscriber_id").eq("slug", p.slug).in("subscriber_id", subs.map((s) => s.id));
          if (e2) throw e2;
          const skip = new Set((had ?? []).map((h) => h.subscriber_id));
          const todo = subs.filter((s) => !skip.has(s.id));
          if (!todo.length) continue;
          const url = `${SITE}/conversations/${p.slug}`;
          const ok = await resend("emails/batch", todo.map((s) => {
            const stop = `${SITE}/conversations/unsubscribe?t=${s.token}`;
            return { from: FROM, reply_to: REPLY_TO, to: [s.email], subject: p.title,
              html: wrap(`${h1(p.title)}<p style="margin:0">${esc(p.teaser)}</p>${button(url, "Read it")}${p.read_min ? `<p style="font-size:13px;color:#6C665D;margin:0">${p.read_min} min read</p>` : ""}`,
                `You asked for this at stuartsingleton.com/conversations. <a href="${stop}" style="color:#6C665D">Unsubscribe</a>`),
              text: `${p.title}\n\n${p.teaser}\n\nRead it: ${url}\n\nYou asked for this at stuartsingleton.com/conversations. Unsubscribe: ${stop}`,
              headers: { "List-Unsubscribe": `<${Deno.env.get("SUPABASE_URL")}/functions/v1/conversation-list?u=${s.token}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } };
          }), `conv-${p.slug}-${todo[0].id}-${todo.length}`);
          if (!ok) { failed = true; break; }
          const { error: e3 } = await sb.from("conversation_sends").upsert(todo.map((s) => ({ slug: p.slug, subscriber_id: s.id })), { onConflict: "slug,subscriber_id", ignoreDuplicates: true });
          if (e3) throw e3;
          sent += todo.length;
        }
        report[p.slug] = sent;
        if (!failed) { const { error: e4 } = await sb.from("conversations").update({ notified_at: now() }).eq("slug", p.slug); if (e4) throw e4; }
      }
      return json({ ok: true, sent: report });
    }

    if (body.action !== "subscribe") return json({ error: "Unknown action." }, 400);
    if (body.website) return json({ ok: true }); // honeypot
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i.test(email) || email.length > 254) return json({ error: "Enter a valid email address." }, 400);
    const all = body.all === true || !body.slug;
    let title = "";
    if (body.slug) {
      const { data: p } = await sb.from("conversations").select("title").eq("slug", String(body.slug)).eq("listed", true).maybeSingle();
      if (!p) return json({ error: "That conversation isn't on the schedule." }, 404);
      title = p.title;
    }
    const { data: row, error: e0 } = await sb.from("conversation_subscribers").select("*").eq("email", email).maybeSingle();
    if (e0) throw e0;
    const live = row && !row.unsubscribed_at;
    const slugs = [...new Set([...(live ? row.slugs : []), ...(body.slug ? [String(body.slug)] : [])])];
    const next = { email, slugs, all_posts: all || (live ? row.all_posts : false), unsubscribed_at: null, confirmed_at: live ? row.confirmed_at : null };
    if (live && row.confirmed_at) {
      const { error } = await sb.from("conversation_subscribers").update(next).eq("id", row.id);
      if (error) throw error;
      return json({ ok: true });
    }
    const recent = row?.confirm_sent_at && Date.now() - Date.parse(row.confirm_sent_at) < 600_000;
    if (!recent) {
      const { count } = await sb.from("conversation_subscribers").select("id", { count: "exact", head: true }).gte("confirm_sent_at", new Date(Date.now() - 86400_000).toISOString());
      if ((count ?? 0) >= DAILY_CONFIRMS) return json({ error: "Too many sign-ups today. Try again tomorrow." }, 429);
    }
    const { data: saved, error } = await sb.from("conversation_subscribers").upsert(next, { onConflict: "email" }).select("id,token").single();
    if (error) throw error;
    if (recent) return json({ ok: true });
    const link = `${SITE}/conversations/confirm?t=${saved.token}`;
    const what = all ? "each new conversation when it opens" : `"${title}" the morning it opens`;
    const ok = await resend("emails", { from: FROM, reply_to: REPLY_TO, to: [email], subject: "Confirm your email for Conversations",
      html: wrap(`${h1("Confirm your email")}<p style="margin:0">Tap below and I'll send you ${esc(what)}.</p>${button(link, "Confirm")}`, "If you didn't ask for this, ignore it and you won't hear from me."),
      text: `Confirm your email and I'll send you ${what}.\n\n${link}\n\nIf you didn't ask for this, ignore it and you won't hear from me.` });
    if (!ok) return json({ error: "Couldn't send the email. Check the address and try again." }, 502);
    await sb.from("conversation_subscribers").update({ confirm_sent_at: now() }).eq("id", saved.id);
    return json({ ok: true });
  } catch (e) {
    console.error("conversation-list", e instanceof Error ? e.message : JSON.stringify(e));
    return json({ error: "Something went wrong. Try again." }, 500);
  }
});
