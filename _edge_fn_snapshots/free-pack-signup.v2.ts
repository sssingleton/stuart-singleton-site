import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// free-pack-signup v2 (2026-12-18: Heliograph link renamed Sunbalance). v1 2026-12-07: the Shop's free packs (packs.is_free) are unlocked by email
// instead of checkout. Body: { email, pack_id, website? (honeypot) }.
//   * pack must be active + free.
//   * one subscribers row per (email, pack); a repeat signup re-sends the same code.
//   * the code is an ordinary codes row (source=free_signup), so code-packs / download-preset and
//     /shop/downloads?code=… work unchanged.
//   * emails the download link via Resend. Never returns the code to the browser (the email is the gate).

const FROM_EMAIL = "prints@stuartsingleton.com";
const SHOP_DOWNLOADS = "https://stuartsingleton.com/shop/downloads";
const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const newCode = () => "SP-" + Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ALPHABET[b % ALPHABET.length]).join("");

async function sendEmail(to: string, subject: string, html: string): Promise<boolean> {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) { console.error("RESEND_API_KEY not set"); return false; }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: `Stuart Singleton <${FROM_EMAIL}>`, to: [to], subject, html }),
  }).catch((e) => { console.error("resend threw", String(e)); return null; });
  if (!r || !r.ok) { console.error("resend failed", r?.status, r ? (await r.text()).slice(0, 300) : ""); return false; }
  return true;
}

function emailHtml(name: string, files: number, code: string, link: string): string {
  return `<div style="font-family:Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;color:#1a1a1a">
    <h2 style="font-weight:600;letter-spacing:.02em">Your ${esc(name)} is here</h2>
    <p>Thanks for signing up. ${files ? `Your ${files === 1 ? "file is" : "files are"}` : "It's"} ready to download:</p>
    <p style="margin:22px 0"><a href="${link}" style="background:#1a1a1a;color:#fff;text-decoration:none;padding:13px 22px;border-radius:6px;font-size:15px;letter-spacing:.03em;display:inline-block">Get your presets</a></p>
    <p style="font-size:13px;color:#666">This link doesn't expire, so keep this email. Your code is <strong style="font-family:Menlo,monospace;color:#1a1a1a;letter-spacing:.08em">${code}</strong> (enter it at <a href="${SHOP_DOWNLOADS}" style="color:#1a1a1a">stuartsingleton.com/shop/downloads</a>).</p>
    <p style="font-size:13px;color:#666"><strong style="color:#1a1a1a">Install:</strong> Lightroom desktop → File → Import Develop Profiles and Presets → pick the .xmp files. Lightroom mobile → Presets → ⋯ → Import Presets.</p>
    <p style="font-size:13px;color:#666"><strong style="color:#1a1a1a">Which one?</strong> Pick the preset that matches when you shot: blue hour, golden hour, high sun, shade or overcast. Get the light right first, then the look. Or let <a href="https://stuartsingleton.com/sunbalance" style="color:#1a1a1a">Sunbalance</a> work it out from your photo's time and place.</p>
    <div style="border-top:1px solid #eee;margin-top:22px;padding-top:16px;font-size:14px">
      <p style="margin:0 0 6px"><strong>Show me what you make.</strong></p>
      <p style="margin:0;color:#444">Post something you edited and tag <a href="https://instagram.com/stuartsingleton.jpg" style="color:#1a1a1a">@stuartsingleton.jpg</a>.</p>
    </div>
    <p style="font-size:12px;color:#aaa;margin-top:20px">Stuart Singleton · You signed up for this at stuartsingleton.com, and I'll send the occasional new preset or photo drop. Reply "unsubscribe" any time to stop. License: use the presets on your own photos, including paid client work. Please don't resell or share the files.</p>
  </div>`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    if (body.website) return json({ ok: true }); // honeypot: pretend success
    const email = String(body.email ?? "").trim().toLowerCase();
    const packId = String(body.pack_id ?? "");
    if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i.test(email) || email.length > 254) return json({ error: "Enter a valid email address." }, 400);
    if (!/^[0-9a-f-]{36}$/i.test(packId)) return json({ error: "Unknown pack." }, 400);

    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: pack } = await sb.from("packs").select("id,name,slug,is_active,is_free,pack_files(id)").eq("id", packId).maybeSingle();
    if (!pack || !pack.is_active || !pack.is_free) return json({ error: "This pack isn't available for free." }, 404);

    // Light abuse guard: at most 5 free signups per email per hour.
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await sb.from("subscribers").select("id", { count: "exact", head: true }).eq("email", email).gte("created_at", since);
    if ((count ?? 0) >= 5) return json({ error: "Too many requests. Try again in a bit." }, 429);

    const { data: existing } = await sb.from("subscribers").select("id,code_id,codes(code)").eq("email", email).eq("pack_id", pack.id).maybeSingle();
    let code: string | null = (existing as any)?.codes?.code ?? null;
    let codeId: string | null = existing?.code_id ?? null;
    for (let i = 0; i < 5 && !code; i++) {
      const c = newCode();
      const { data: row, error } = await sb.from("codes").insert({ code: c, pack_id: pack.id, is_bundle: false, max_redemptions: 10, source: "free_signup" }).select("id").single();
      if (!error && row) { code = c; codeId = row.id; } else console.error("code insert failed:", error?.message);
    }
    if (!code) return json({ error: "Something went wrong. Try again." }, 500);

    if (existing) await sb.from("subscribers").update({ code_id: codeId, unsubscribed_at: null }).eq("id", existing.id);
    else {
      const { error } = await sb.from("subscribers").insert({ email, pack_id: pack.id, code_id: codeId, source: "free_pack", consent_marketing: true });
      if (error) console.error("subscriber insert failed:", error.message);
    }

    const link = `${SHOP_DOWNLOADS}?code=${encodeURIComponent(code)}`;
    const sent = await sendEmail(email, `Your ${pack.name}`, emailHtml(pack.name, (pack.pack_files ?? []).length, code, link));
    if (!sent) return json({ error: "Couldn't send the email. Check the address and try again." }, 502);
    console.log(`free pack sent: ${pack.slug}`);
    return json({ ok: true });
  } catch (e) {
    console.error("free-pack-signup", String(e));
    return json({ error: "Something went wrong. Try again." }, 500);
  }
});
