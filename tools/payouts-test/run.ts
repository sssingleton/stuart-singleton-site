// Tests the payouts SQL and the real edge function files against a Postgres in memory and a pretend Stripe.
// Nothing leaves this computer.   npx deno@2 run -A tools/payouts-test/run.ts
// Covers: the sums, holds, refunds before and after payment, disputes, double presses, lost replies from Stripe,
// who may call what, and that a referral code never changes what a buyer is charged.
// deno-lint-ignore-file no-explicit-any
import { PGlite } from "npm:@electric-sql/pglite@0.6.4";
import { pgcrypto } from "npm:@electric-sql/pglite@0.6.4/contrib/pgcrypto";

const ROOT = new URL("../../", import.meta.url).pathname, SNAP = ROOT + "_edge_fn_snapshots/";
const pg = new PGlite({ extensions: { pgcrypto } });
let n = 0, bad = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  n++; const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { bad++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const q = async (sql: string, p: any[] = []) => (await pg.query(sql, p)).rows as any[];

// ── the parts of the site's database this touches ──
await pg.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema extensions; create extension pgcrypto schema extensions; create schema cron; create schema net;
create function cron.schedule(text, text, text) returns bigint language sql as 'select 1::bigint';
create table app_job_tokens (name text primary key, token text, created_at timestamptz default now());
create table photos (id bigint primary key, src text, tags text, for_sale boolean default true);
create table photo_assets (photo_id bigint, variant text, width int, height int, is_print_default boolean, created_at timestamptz default now());
create table client_galleries (id uuid primary key);
create table print_orders (id uuid primary key default gen_random_uuid(), photo_id bigint, sku text, frame_color text, copies int, stripe_session_id text unique,
  status text default 'pending', customer_email text, amount_total int, currency text, created_at timestamptz default now(), items jsonb, gallery_id uuid, shipping_address jsonb);
create table preset_orders (id uuid primary key default gen_random_uuid(), kind text, pack_id uuid, pack_ids uuid[], stripe_session_id text unique, status text default 'pending',
  amount_total int, currency text, created_at timestamptz default now(), src text);
create table print_products (sku text, label text, price_cents int, set_price_cents int, attributes jsonb, option_attributes jsonb, short_in numeric, long_in numeric, ratio numeric, min_dpi int, countries text[], active boolean, channel text);
create table prodigi_quotes (sku text, country text, ok boolean, items_cents int, shipping_cents int, tax_cents int, total_cents int, cost_cents int);
create table shipping_surcharges (sku text, country text, fee_cents int);
create table packs (id uuid primary key, name text, kind text, is_active boolean, cover_image_url text, sort_order int, price_cents int, member_price_cents int);
create table codes (code text, source text, expires_at timestamptz);
insert into photos values (1,'https://x/1.jpg','portrait, Model One , blue'),(2,'https://x/2.jpg','model one, Model Two'),(3,'https://x/3.jpg','landscape'),(4,'https://x/4.jpg','model onerous');
insert into photo_assets select id,'print-master',7200,4800,true from photos;
insert into print_products values ('GLOBAL-FAP-8X12','Paper 8x12',4500,3200,'{}','{}',8,12,1.5,200,'{US}',true,'shop'),('GLOBAL-CFPM-MOTH-8X12','Framed 8x12',11900,11900,'{}','{"color":["black"]}',8,12,1.5,200,'{US}',true,'shop');
-- cost_cents 0 makes prints free to make, so most sums below are of the plain price. "net" near the end uses real costs.
insert into prodigi_quotes values ('GLOBAL-FAP-8X12','US',true,800,700,100,1600,0),('GLOBAL-CFPM-MOTH-8X12','US',true,4000,1200,400,5600,0);
insert into packs values ('00000000-0000-4000-8000-000000000001','Pack A','preset',true,null,1,1000,null);
`);
const limits = await Deno.readTextFile(SNAP + "attempt-limits-and-guards.v1.sql");
await pg.exec(limits.slice(0, limits.indexOf("-- Run limits.sql first")));
const SQL = await Deno.readTextFile(ROOT + "_sql/2026-12-26-payouts.sql");
const NET = await Deno.readTextFile(ROOT + "_sql/2026-12-26-payouts-net.sql");
await pg.exec(SQL); await pg.exec(SQL); await pg.exec(NET); await pg.exec(NET); // running it twice must be harmless

// ── a stand-in for supabase-js, over that database ──
let isAdmin = false;
class Q implements PromiseLike<any> {
  w: string[] = []; p: any[] = []; cols = "*"; ins: any = null; one = 0; ord: string[] = [];
  constructor(public t: string) {}
  select(c: string) { this.cols = c; return this; }
  insert(o: any) { this.ins = o; return this; }
  eq(c: string, v: any) { this.p.push(v); this.w.push(`${c}::text = $${this.p.length}::text`); return this; }
  in(c: string, v: any[]) { this.p.push(v.map(String)); this.w.push(`${c}::text = any($${this.p.length}::text[])`); return this; }
  not(c: string, _o: string, _v: any) { this.w.push(`${c} is not null`); return this; }
  order(c: string, o: any) { this.ord.push(`${c} ${o?.ascending === false ? "desc" : "asc"}`); return this; }
  single() { this.one = 2; return this; } maybeSingle() { this.one = 1; return this; }
  async run() {
    try {
      if (this.ins) {
        const k = Object.keys(this.ins);
        await q(`insert into ${this.t} (${k}) values (${k.map((_, i) => `$${i + 1}`)})`, k.map((x) => x === "items" ? JSON.stringify(this.ins[x]) : this.ins[x]));
        return { data: null, error: null };
      }
      const r = await q(`select ${this.cols} from ${this.t} ${this.w.length ? "where " + this.w.join(" and ") : ""} ${this.ord.length ? "order by " + this.ord : ""}`, this.p);
      return this.one ? { data: r[0] ?? null, error: this.one === 2 && !r[0] ? { message: "none" } : null } : { data: r, error: null };
    } catch (e) { return { data: null, error: { message: (e as Error).message } }; }
  }
  then(a: any, b: any) { return this.run().then(a, b); }
}
(globalThis as any).__createClient = () => ({
  from: (t: string) => new Q(t),
  rpc: async (fn: string, args: any = {}) => {
    if (fn === "is_site_admin") return { data: isAdmin, error: null };
    try {
      const k = Object.keys(args);
      const r = await q(`select to_jsonb(public.${fn}(${k.map((x, i) => `${x} => $${i + 1}`)})) v`, k.map((x) => args[x]));
      return { data: r[0].v, error: null };
    } catch (e) { return { data: null, error: { message: (e as Error).message } }; }
  },
});

// ── a pretend Stripe ──
const st = { sessions: {} as any, charges: {} as any, disputes: {} as any, transfers: [] as any[], idem: {} as any, accounts: {} as any, balance: 100000, posts: [] as any[], mode: "", hold: false, waiting: null as any, waiting2: null as any };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (u: any, o: any = {}) => {
  const url = new URL(String(u)), R = (b: any, s = 200) => new Response(JSON.stringify(b), { status: s });
  if (url.host === "sb.test") return handlers["create-checkout-session"](new Request(url, o));
  if (url.host === "api.prodigi.com") return R({}, 500);
  if (url.host !== "api.stripe.com") return realFetch(u, o);
  const path = url.pathname.replace("/v1/", ""), body = Object.fromEntries(new URLSearchParams(o.body ?? "")), idem = o.headers?.["Idempotency-Key"];
  if (o.method === "POST") st.posts.push({ path, body, idem });
  if (path === "balance") return R({ available: [{ currency: "usd", amount: st.balance }] });
  if (path === "checkout/sessions") { const id = `cs_${st.posts.length}`; return R({ id, url: "https://pay/" + id }); }
  if (path.startsWith("checkout/sessions/") && st.hold) await new Promise<void>((r) => st.waiting2 = r);
  if (path.startsWith("checkout/sessions/")) return R(st.sessions[path.split("/")[2]] ?? {}, st.sessions[path.split("/")[2]] ? 200 : 404);
  if (path.startsWith("charges/")) { const c = st.charges[path.split("/")[1]]; return c ? R(c) : R({ error: { message: "No such charge" } }, 404); }
  if (path === "disputes") return R({ data: st.disputes[url.searchParams.get("charge")!] ?? [] });
  if (path === "transfers" && o.method === "GET") { if (st.mode === "list-401") return R({ error: { message: "bad key" } }, 401); return R({ data: st.transfers.filter((t) => t.transfer_group === url.searchParams.get("transfer_group")) }); }
  if (path === "transfers") {
    if (st.mode === "refuse") return R({ error: { message: "Insufficient funds" } }, 400);
    if (st.mode === "lost-before") throw new Error("network down");
    if (!st.idem[idem]) { st.idem[idem] = { id: `tr_${st.transfers.length + 1}`, ...body }; st.transfers.push(st.idem[idem]); }
    if (st.mode === "lost-after") throw new Error("reply lost");
    return R(st.idem[idem]);
  }
  if (path === "accounts") { const a = st.idem[idem] ??= { id: `acct_${Object.keys(st.accounts).length + 1}`, capabilities: { transfers: "inactive" }, payouts_enabled: false }; st.accounts[a.id] = a; return R(a); }
  if (path.startsWith("accounts/") && st.hold) await new Promise<void>((r) => st.waiting = r);
  if (path.startsWith("accounts/")) return R(st.accounts[path.split("/")[1]]);
  if (path === "account_links") return R({ url: "https://connect.stripe.com/setup/" + body.account });
  return R({ error: { message: "unhandled " + path } }, 500);
}) as any;

// ── the real function files ──
for (const [k, v] of Object.entries({ SUPABASE_URL: "https://sb.test", SUPABASE_SERVICE_ROLE_KEY: "s", SUPABASE_ANON_KEY: "a", STRIPE_SECRET_KEY: "sk", PRODIGI_API_KEY: "p" })) Deno.env.set(k, v);
const handlers: Record<string, (r: Request) => Promise<Response>> = {};
const tmp = await Deno.makeTempDir();
async function load(name: string, folder: string) {
  const dir = `${tmp}/${folder}`; await Deno.mkdir(dir);
  for await (const f of Deno.readDir(SNAP + folder)) {
    let t = await Deno.readTextFile(`${SNAP + folder}/${f.name}`);
    t = t.replace(/^import "jsr:.*$/m, "").replace(/^import \{ createClient \}.*$/m, "const createClient = (globalThis as any).__createClient;").replace("Deno.serve(", "(globalThis as any).__serve(");
    await Deno.writeTextFile(`${dir}/${f.name}`, t);
  }
  (globalThis as any).__serve = (h: any) => handlers[name] = h;
  await import(`file://${dir}/index.ts`);
}
await load("payouts", "payouts.v2");
await load("old", "create-checkout-session.v39"); await load("old-digital", "create-digital-checkout.v6");
await load("create-checkout-session", "create-checkout-session.v40"); await load("create-digital-checkout", "create-digital-checkout.v7");
const post = async (fn: string, body: any, headers: any = {}) => { const r = await handlers[fn](new Request("https://x", { method: "POST", body: JSON.stringify(body), headers: { "cf-connecting-ip": "1.2.3.4", ...headers } })); return { s: r.status, b: await r.json() }; };
const adm = async (action: string, args: any = {}) => { isAdmin = true; const r = await post("payouts", { action, args }); isAdmin = false; return r; };
const log = console.error; console.error = () => {}; console.log("ready");

// ── who may call what ──
for (const a of ["page", "save_settings", "save_person", "manual", "cancel", "signup_link", "sync", "pay", "check_stripe", "nonsense"]) eq(`stranger ${a}`, (await post("payouts", { action: a, args: {} })).s, 403);
eq("daily, no token", (await post("payouts", { action: "daily" })).s, 403);
eq("daily, wrong token", (await post("payouts", { action: "daily" }, { "x-job-token": "x" })).s, 403);
const token = (await q("select token from app_job_tokens where name='payouts'"))[0].token;
const daily = () => post("payouts", { action: "daily" }, { "x-job-token": token });
for (const role of ["anon", "authenticated"]) {
  for (const t of ["settings", "people", "orders", "transfers", "earnings"]) {
    await pg.exec(`set role ${role}`); let m = "allowed"; try { await q(`select * from payout_${t}`); } catch (e) { m = (e as Error).message.slice(0, 17); } await pg.exec("reset role"); eq(`${role} reads payout_${t}`, m, "permission denied");
  }
  const open = await q(`select proname from pg_proc where pronamespace='public'::regnamespace and proname like 'payout\\_%' and has_function_privilege('${role}', oid, 'execute')`);
  eq(`${role} can run`, open, []);
}

// ── switched off ──
const mk = async (o: any) => { const r = await adm("save_person", { active: true, ...o }); if (r.s !== 200) throw new Error(r.b.error); return r.b.id as string; };
const one = await mk({ name: "One", email: "one@example.com", code: "one", photo_tag: "model one", release_signed_on: "2020-01-01", agreement_signed_on: "2020-01-01" });
const two = await mk({ name: "Two", photo_tag: "Model Two", agreement_signed_on: "2020-01-01" });
eq("off: codes closed", (await post("payouts", { action: "open" })).b, { open: false });
eq("off: code is nobody", (await post("payouts", { action: "check", code: "ONE" })).b, { ok: false });
eq("can't switch on without rates", (await adm("save_settings", { is_on: true, hold_days: 30, min_cents: 2500 })).b, { error: "Fill in all three rates first" });
eq("daily while off", (await daily()).b, { recorded: 0, checked: 0, waiting: 0, errors: [], paid: 0 });
const RATES = { referral_print_pct: 10, referral_digital_pct: 30, royalty_print_pct: 10, hold_days: 30, min_cents: 2500 };
eq("rates alone don't start it", [(await adm("save_settings", { ...RATES, is_on: false })).s, (await q("select is_on, started_at from payout_settings"))[0]], [200, { is_on: false, started_at: null }]);
await adm("save_settings", { ...RATES, is_on: true });
eq("on: codes open", (await post("payouts", { action: "open" })).b, { open: true });
eq("on: code in lower case", (await post("payouts", { action: "check", code: " one " })).b, { ok: true });

// ── checkouts: same Stripe request with v39, v40, a good code and a bad one ──
const items = [{ photoId: 1, sku: "GLOBAL-FAP-8X12", copies: 3 }, { photoId: 2, sku: "GLOBAL-CFPM-MOTH-8X12", frameColor: "black", copies: 1 }];
const U = { successUrl: "https://stuartsingleton.com/print-success", cancelUrl: "https://stuartsingleton.com/shop" };
const sent = async (fn: string, body: any) => { const r = await post(fn, body); const p = st.posts.at(-1).body; const { ["metadata[order_id]"]: _a, ["metadata[digital_order_id]"]: _b, ...rest } = p; return { s: r.s, p: rest, sid: r.b.url?.split("/").pop() }; };
const bodies: any[] = [
  { items, pricing: "set", destination: "US", ...U }, { items, ...U }, { photoId: 3, sku: "GLOBAL-FAP-8X12", copies: 2, pricing: "set", destination: "US", ...U }];
for (const [i, b] of bodies.entries()) {
  const a = await sent("old", b), c = await sent("create-checkout-session", b), d = await sent("create-checkout-session", { ...b, ref: "NOBODY" }), e = await sent("create-checkout-session", { ...b, ref: "one" });
  eq(`print ${i}: v40 = v39`, c.p, a.p); eq(`print ${i}: bad code ignored`, d.p, a.p);
  const { ["metadata[ref]"]: r, ...rest } = e.p; eq(`print ${i}: good code only adds a mark`, [r, rest], ["1", a.p]);
  eq(`print ${i}: saved person`, (await q("select ref_person from print_orders where stripe_session_id = any($1) order by ref_person nulls first", [[c.sid, d.sid, e.sid]])).map((x) => x.ref_person), [null, null, one]);
}
eq("quote is unchanged", (await post("create-checkout-session", { ...bodies[0], quoteOnly: true })).b, (await post("old", { ...bodies[0], quoteOnly: true })).b);
const PACK = ["00000000-0000-4000-8000-000000000001"];
for (const [i, b] of [{ packIds: PACK, ...U }, { packIds: PACK, items, pricing: "set", destination: "US", ...U }].entries()) {
  const a = await sent("old-digital", b), c = await sent("create-digital-checkout", b), e = await sent("create-digital-checkout", { ...b, ref: "ONE" });
  eq(`digital ${i}: v7 = v6`, c.p, a.p);
  const { ["metadata[ref]"]: r, ...rest } = e.p; eq(`digital ${i}: good code only adds a mark`, [r, rest], ["1", a.p]);
  eq(`digital ${i}: saved person`, (await q("select ref_person from preset_orders where stripe_session_id=$1", [e.sid]))[0].ref_person, one);
}
for (const ref of [null, 5, {}, "x".repeat(5000), "a'; drop table photos;--", ""]) eq(`odd code ${String(ref).slice(0, 12)}`, (await sent("create-checkout-session", { ...bodies[2], ref })).s, 200);
for (let i = 0; i < 35; i++) await post("payouts", { action: "check", code: "WRONG" + i });
eq("too many wrong codes still checks out", (await sent("create-checkout-session", { ...bodies[2], ref: "ONE" })).s, 200);
await pg.exec("delete from rate_hits");

// ── sums ──
const NOW = Math.floor(Date.now() / 1000);
async function paid(sid: string, email = "buyer@example.com", o: any = {}) {
  await q("update print_orders set status='submitted', shipping_address='{\"country\":\"US\"}' where stripe_session_id=$1", [sid]); await q("update preset_orders set status='delivered' where stripe_session_id=$1", [sid]);
  st.charges["ch_" + sid] = { id: "ch_" + sid, amount: 20000, amount_refunded: 0, disputed: false, created: NOW, balance_transaction: { amount: 20000, fee: 0 }, ...o.charge };
  st.sessions[sid] = { id: sid, payment_status: "paid", amount_subtotal: 1000, total_details: { amount_discount: o.discount ?? 0 }, customer_details: { email }, payment_intent: { latest_charge: st.charges["ch_" + sid] } };
}
const buy = async (fn: string, b: any, email?: string, o?: any) => { const r = await sent(fn, b); await paid(r.sid, email, o); return r.sid as string; };
const sync = async () => (await adm("sync")).b;
const rows = (sid: string) => q("select p.name, e.kind, e.base_cents b, e.amount_cents a, e.status s from payout_earnings e join payout_people p on p.id=e.person_id where session_id=$1 order by p.name, kind, a desc", [sid]);
// 3 paper at $32 less 15% = $27.20 each ($81.60) and one frame at $119.00. Photo 2 also shows Two, who has no release.
const A = await buy("create-checkout-session", { ...bodies[0], ref: "ONE" });
eq("sync records it once", [(await sync()).recorded, (await sync()).recorded], [1, 0]);
eq("print order", await rows(A), [{ name: "One", kind: "referral", b: 20060, a: 2006, s: "held" }, { name: "One", kind: "royalty", b: 20060, a: 2006, s: "held" }]);
await adm("save_person", { id: two, name: "Two", photo_tag: "Model Two", release_signed_on: "2020-01-01", agreement_signed_on: "2020-01-01", active: true });
const B = await buy("create-checkout-session", bodies[0]); await sync();
eq("two people split the frame", await rows(B), [{ name: "One", kind: "royalty", b: 20060, a: 1411, s: "held" }, { name: "Two", kind: "royalty", b: 11900, a: 595, s: "held" }]);
const C = await buy("create-digital-checkout", { packIds: PACK, ref: "ONE", ...U }, undefined, { discount: 250 }); await sync();
eq("downloads less a 25% promo", await rows(C), [{ name: "One", kind: "digital", b: 750, a: 225, s: "held" }]);
const D = await buy("create-digital-checkout", { packIds: PACK, items: [items[1]], pricing: "set", destination: "US", ref: "ONE", ...U }); await sync();
eq("mixed cart", (await rows(D)).map((r) => [r.name, r.kind, r.a]), [["One", "digital", 300], ["One", "referral", 1190], ["One", "royalty", 595], ["Two", "royalty", 595]]);
const E = await buy("create-checkout-session", { ...bodies[2], ref: "ONE" }, "ONE@example.com"); await sync();
eq("own code earns nothing", await rows(E), []);
const F = await buy("create-checkout-session", bodies[2]);
eq("an order that owes nobody is never looked up", (await q("select payout_candidates() c"))[0].c.includes(F), false);
const G = await sent("create-checkout-session", { ...bodies[2], ref: "ONE" });
st.sessions[G.sid] = { payment_status: "unpaid" }; await q("update print_orders set status='submitted' where stripe_session_id=$1", [G.sid]); await sync();
eq("unpaid checkout isn't recorded", await rows(G.sid), []); await q("update print_orders set status='cancelled' where stripe_session_id=$1", [G.sid]);
await q("insert into client_galleries values ($1)", [one]); await q("insert into print_orders (stripe_session_id,status,gallery_id,ref_person,items) values ('cs_gal','submitted',$1,$1,'[]')", [one]);
await q("insert into print_orders (stripe_session_id,status,ref_person,items,created_at) values ('cs_old','submitted',$1,'[]',now()-interval '9 days')", [one]);
eq("client galleries and older orders don't count", (await q("select payout_candidates() c"))[0].c, []);
eq("a tag must match whole", (await q("select payout_has_tag('model onerous','model one') a, payout_has_tag('x, MODEL ONE','model one') b, payout_has_tag('a,,b','') c, payout_has_tag(null,'a') d"))[0], { a: false, b: true, c: false, d: false });

// ── refunds and disputes while held ──
const stale = () => pg.exec("update payout_orders set checked_at = now() - interval '2 days'");
st.charges["ch_" + B].amount_refunded = 10000; await stale(); await sync();
eq("half refunded, half owed", (await rows(B)).map((r) => r.a), [705, 297]);
await stale(); await sync(); eq("checking again changes nothing", (await rows(B)).map((r) => r.a), [705, 297]);
st.charges["ch_" + B].amount_refunded = 20000; await stale(); await sync(); eq("fully refunded", (await rows(B)).map((r) => r.a), [0, 0]);

// ── signing up ──
eq("bad signup link", (await post("payouts", { action: "signup", key: "x" })).s, 404);
const link = (await adm("signup_link", { id: one })).b.url, key = link.split("#")[1];
eq("link is stable", (await adm("signup_link", { id: one })).b.url, link);
eq("signup goes to Stripe", (await post("payouts", { action: "signup", key })).b.url, "https://connect.stripe.com/setup/acct_1");
await post("payouts", { action: "signup", key }); eq("one account only", Object.keys(st.accounts).length, 1);
eq("key stays off the page data", JSON.stringify((await adm("page")).b).includes(key), false);

// ── paying ──
const pay = async (id = one) => { const r = await adm("pay", { id }); return r.b.error ?? r.b.cents; };
const later = () => pg.exec("update payout_transfers set tried_at = tried_at - interval '10 minutes'");
const ready = async (id = one) => (await q("select payout_ready_cents($1) c", [id]))[0].c;
eq("held money can't be paid", await ready(), 0);
eq("no Stripe yet", await pay(), "One hasn't finished Stripe signup yet");
st.accounts.acct_1.capabilities.transfers = "active"; st.accounts.acct_1.payouts_enabled = true;
eq("signup says done", (await post("payouts", { action: "signup", key })).b, { done: true });
eq("under the minimum", await pay(), "Only $0.00 is ready, and the smallest payout is $25.00");
await pg.exec("update payout_earnings set available_on = now() - interval '1 minute'");
eq("ready", await ready(), 2006 + 2006 + 225 + 300 + 1190 + 595);
st.charges["ch_" + D].disputed = true; st.disputes["ch_" + D] = [{ status: "needs_response" }]; await stale(); await sync();
eq("disputed order is held back", await ready(), 4237);
st.disputes["ch_" + D] = [{ status: "won" }]; await stale(); await sync(); eq("won dispute comes back", await ready(), 6322);
st.disputes["ch_" + D] = [{ status: "lost" }]; await stale(); await sync(); eq("lost dispute is gone", await ready(), 4237);
st.balance = 100; eq("not enough in Stripe", (await pay()).slice(0, 40), "Nothing was sent. Your Stripe balance ha"); eq("nothing sent", [st.transfers.length, await ready()], [0, 4237]); st.balance = 100000;
st.mode = "refuse"; eq("Stripe says no", await pay(), "Nothing was sent. Insufficient funds"); eq("still owed", await ready(), 4237);
st.accounts.acct_1.payouts_enabled = false; st.mode = ""; eq("Stripe wants more from them", (await pay()).slice(0, 35), "Nothing was sent. Stripe needs more"); st.accounts.acct_1.payouts_enabled = true;
st.charges["ch_" + C].amount_refunded = 20000; // refunded minutes before paying
st.mode = "lost-after"; eq("reply lost", (await pay()).slice(0, 22), "Stripe didn't confirm "); eq("last-minute refund came off", [st.transfers.length, st.transfers[0].amount], [1, "4012"]);
eq("not again while it may be on its way", (await pay()).slice(0, 34), "A payout to One is already on its ");
await later(); st.mode = "list-401"; await pay(); eq("a failed look-up never frees the money", [await ready(), (await q("select status from payout_transfers order by created_at desc limit 1"))[0].status], [0, "sending"]);
st.mode = ""; await later(); eq("pressing again finds it", await pay(), 4012); eq("one transfer", st.transfers.length, 1);
eq("nothing left", await pay(), "Only $0.00 is ready, and the smallest payout is $25.00");
eq("marked paid", (await rows(A)).map((r) => r.s), ["paid", "paid"]);
await adm("manual", { id: one, cents: 4000, note: "Referred a shoot" });
st.mode = "lost-before"; await pay(); eq("request never arrived", st.transfers.length, 1); st.mode = ""; await later(); eq("then it goes", [await pay(), st.transfers.length], [4000, 2]);

// ── refund after payment comes off the next payout ──
st.charges["ch_" + A].amount_refunded = 10000; await stale(); await sync(); await stale(); await sync();
eq("owed back once", await ready(), -2006);
await adm("manual", { id: one, cents: 5000, note: "Another shoot" });
const both = await Promise.all([pay(), pay()]);
eq("two presses at once send one payout", [st.transfers.length, both.filter((x) => x === 2994).length >= 1], [3, true]);
st.charges["ch_" + A].amount_refunded = 20000; await stale(); await sync(); eq("rest refunded later", await ready(), -2006);

// ── the ways a payout could go out twice or wrongly ──
await adm("manual", { id: one, cents: 2006 + 4000, note: "Shoot" }); st.balance = 6000;
st.hold = true; const slow = pay(); while (!st.waiting) await new Promise((r) => setTimeout(r, 1)); // first one is stuck asking about the account
eq("a second press can't take it over", (await pay()).slice(0, 34), "A payout to One is already on its ");
st.waiting(); st.hold = false; eq("the first one goes", [await slow, st.transfers.length], [4000, 4]); st.balance = 100000;
const H = await buy("create-checkout-session", { ...bodies[0], ref: "ONE" }); await sync(); await pg.exec("update payout_earnings set available_on = now() - interval '1 minute'");
st.mode = "lost-before"; await pay(); st.mode = ""; st.charges["ch_" + H].amount_refunded = 20000; await later();
eq("refunded before the retry", await pay(), "Only $0.00 is ready, and the smallest payout is $25.00"); eq("so nothing went", [st.transfers.length, await ready()], [4, 0]);
await adm("manual", { id: one, cents: 3000, note: "Shoot" }); st.mode = "lost-before"; await pay(); st.mode = ""; await later();
const lost = (await q("select id from payout_transfers where status='sending'"))[0].id;
await q("select payout_finish($1, null, 'given up')", [lost]); await q("select payout_finish($1, 'tr_late', null)", [lost]); await q("select payout_finish($1, 'tr_late', null)", [lost]);
eq("a transfer that turns up late is never lost", [await ready(), (await q("select status, stripe_transfer t from payout_transfers where id=$1", [lost]))[0]], [0, { status: "sent", t: "tr_late" }]);
st.transfers.push({ amount: 3000 });
const J = await buy("create-checkout-session", { ...bodies[0], ref: "ONE" }), K = await buy("create-checkout-session", { ...bodies[0], ref: "ONE" }); await sync();
await stale(); await q("update payout_orders set checked_at = checked_at - interval '9 days' where session_id=$1", [J]);
const chJ = st.charges["ch_" + J]; delete st.charges["ch_" + J]; st.charges["ch_" + K].amount_refunded = 20000;
const sk = await sync(); eq("one unreadable charge doesn't stop the rest", [sk.errors.length, (await rows(K)).map((r) => r.a)], [1, [0, 0, 0]]);
await pg.exec("update payout_earnings set available_on = now() - interval '1 minute'"); eq("but it does stop paying for that order", (await adm("pay", { id: one })).s, 502);
st.charges["ch_" + J] = chJ; eq("then it pays", await pay(), 2006 + 1411); 
chJ.amount_refunded = 20000; await stale(); await sync(); eq("refund to take back", await ready(), -(2006 + 1411));
for (const r of await q("select id from payout_earnings where status='held' and kind='refund'")) await adm("cancel", { id: r.id });
await stale(); await sync(); eq("letting it go sticks", await ready(), 0);
chJ.amount_refunded = 0; await stale(); await sync(); eq("and isn't paid again if the refund is reversed", await ready(), 0); chJ.amount_refunded = 20000;
const L = await buy("create-checkout-session", { ...bodies[2], ref: "ONE" }); await adm("save_settings", { ...RATES, referral_print_pct: 5, is_on: true });
eq("a sale keeps the rate it was made under", (await rows(L)).map((r) => r.a), [640]); await adm("save_settings", { ...RATES, is_on: true });
const M = await buy("create-checkout-session", { ...bodies[2], ref: "ONE" }), me1 = { id: one, name: "One", email: "one@example.com", code: "one", photo_tag: "model one", release_signed_on: "2020-01-01", agreement_signed_on: "2020-01-01", active: true };
await adm("save_person", { ...me1, referral_pct: "2" }); eq("their own rate too", (await rows(M)).map((r) => r.a), [640]); await adm("save_person", me1);
const Z = await buy("create-checkout-session", { ...bodies[2], ref: "ONE" }); st.hold = true; // Stripe hangs
const off = adm("save_settings", { ...RATES, is_on: false }); while (!st.waiting2) await new Promise((r) => setTimeout(r, 1));
eq("off doesn't wait for Stripe", (await q("select is_on from payout_settings"))[0].is_on, false); st.hold = false; st.waiting2(); await off; eq("and the sale still counts", (await rows(Z)).length, 1); await adm("save_settings", { ...RATES, is_on: true });

// ── automatic ──
await adm("manual", { id: one, cents: 9000, note: "Shoot" });
eq("auto is off", (await daily()).b.paid, 0);
await adm("save_settings", { ...RATES, is_on: true, auto_pay: true });
eq("not twice in a month", (await daily()).b.paid, 0);
await pg.exec("update payout_transfers set sent_at = sent_at - interval '40 days'"); eq("next month", (await daily()).b.paid, 1);
await adm("manual", { id: two, cents: 9000, note: "Shoot" }); await q("update payout_people set stripe_account='acct_1x', stripe_ready=true where id=$1", [two]);
eq("a first payout is never automatic", (await daily()).b.paid, 0);
await adm("save_settings", { ...RATES, is_on: false, auto_pay: true }); await adm("manual", { id: one, cents: 9000, note: "Shoot" });
await pg.exec("update payout_transfers set sent_at = sent_at - interval '40 days'");
eq("paused sends nothing", [(await daily()).b.paid, await pay()], [0, "Payouts are switched off"]);
eq("paused still knows codes", (await post("payouts", { action: "check", code: "ONE" })).b, { ok: true });
eq("cancel", (await adm("cancel", { id: (await q("select id from payout_earnings where status='held' and kind='manual' limit 1"))[0].id })).s, 200);
eq("can't cancel paid money", (await adm("cancel", { id: (await q("select id from payout_earnings where status='paid' limit 1"))[0].id })).b.error, "Only money that hasn't been sent can be cancelled");
// ── net: price less the lab's cost with its tax, less the card fee ──
await pg.exec("update prodigi_quotes set cost_cents = 1650 where sku like '%FAP%'; update prodigi_quotes set cost_cents = 5720 where sku like '%CFPM%'"); // paper costs $8.80 to make, the frame $44.00
await adm("save_settings", { ...RATES, royalty_print_pct: 25, is_on: true });
const fee = { charge: { balance_transaction: { amount: 20000, fee: 1000 } } }; // 5%
const N1 = await buy("create-checkout-session", { ...bodies[0], ref: "ONE" }, undefined, fee); await sync();
// paper 3 x ($27.20 x 0.95 - $8.80) = $51.12, frame $119.00 x 0.95 - $44.00 = $69.05, and Two shares the frame
eq("net: prints", await rows(N1), [{ name: "One", kind: "referral", b: 12017, a: 1201, s: "held" }, { name: "One", kind: "royalty", b: 12017, a: 2141, s: "held" }, { name: "Two", kind: "royalty", b: 6905, a: 863, s: "held" }]);
st.charges["ch_" + N1].amount_refunded = 10000; await stale(); await sync(); eq("net: half refunded", (await rows(N1)).map((r) => r.a), [600, 1070, 431]);
const N2 = await buy("create-digital-checkout", { packIds: PACK, ref: "ONE", ...U }, undefined, { ...fee, discount: 250 }); await sync();
eq("net: downloads", await rows(N2), [{ name: "One", kind: "digital", b: 713, a: 213, s: "held" }]);
const N3 = await buy("create-checkout-session", { ...bodies[2], ref: "ONE" }, undefined, { charge: { balance_transaction: null } });
eq("net: no fee yet, so it waits", [(await sync()).waiting, await rows(N3)], [1, []]);
eq("net: rates can't change while it waits", [(await adm("save_settings", { ...RATES, referral_print_pct: 5, is_on: true })).s, (await adm("save_settings", { ...RATES, royalty_print_pct: 25, is_on: true })).s, Number((await q("select referral_print_pct r from payout_settings"))[0].r)], [409, 200, 10]);
await adm("save_settings", { ...RATES, royalty_print_pct: 25, is_on: false }); eq("net: but it can always be switched off", (await q("select is_on from payout_settings"))[0].is_on, false); await adm("save_settings", { ...RATES, royalty_print_pct: 25, is_on: true });
st.charges["ch_" + N3].balance_transaction = { amount: 20000, fee: 1000 }; await sync(); eq("net: then it counts", (await rows(N3)).map((r) => r.b), [4320]);
await pg.exec("update prodigi_quotes set cost_cents = 99999 where sku like '%FAP%'");
const N4 = await buy("create-checkout-session", { ...bodies[2], ref: "ONE" }, undefined, fee); await sync(); eq("net: a sale at a loss pays nobody", await rows(N4), []);
const N5 = await buy("create-checkout-session", { ...bodies[2], ref: "ONE" }, undefined, fee); await q("update print_orders set shipping_address='{\"country\":\"ZZ\"}' where stripe_session_id=$1", [N5]); await sync();
eq("net: unknown lab cost is flagged, not guessed", [await rows(N5), (await q("select problem p from payout_orders where session_id=$1", [N5]))[0].p], [[], "The lab's cost for a print on this order isn't known, so no print share was worked out"]);
await pg.exec("insert into prodigi_quotes values ('GLOBAL-FAP-8X12','GB',true,1000,500,300,1800,1800)"); // tax is inside the total outside the US
const N6 = await buy("create-checkout-session", { ...bodies[2], ref: "ONE" }, undefined, fee); await q("update print_orders set shipping_address='{\"country\":\"gb\"}' where stripe_session_id=$1", [N6]); await sync();
eq("net: lab tax outside the US", (await rows(N6)).map((r) => r.b), [3680]);
const N7 = await buy("create-digital-checkout", { packIds: PACK, items: [items[1]], pricing: "set", destination: "US", ref: "ONE", ...U }, undefined, fee); await q("update print_orders set status='pending', shipping_address=null where stripe_session_id=$1", [N7]);
eq("net: a mixed cart waits for its prints", [(await sync()).waiting, await rows(N7)], [1, []]);
await q("update print_orders set status='submitted', shipping_address='{\"country\":\"US\"}' where stripe_session_id=$1", [N7]); await sync();
eq("net: then both halves count", (await rows(N7)).map((r) => [r.name, r.kind, r.b]), [["One", "digital", 950], ["One", "referral", 6905], ["One", "royalty", 6905], ["Two", "royalty", 6905]]);
await pg.exec("update prodigi_quotes set items_cents = 0 where country = 'GB'");
const N8 = await buy("create-checkout-session", { ...bodies[2], ref: "ONE" }, undefined, fee); await q("update print_orders set shipping_address='{\"country\":\"GB\"}' where stripe_session_id=$1", [N8]); await sync();
eq("net: a lab cost of zero is unknown, not free", [await rows(N8), !!(await q("select problem p from payout_orders where session_id=$1", [N8]))[0].p], [[], true]);
const N9 = await buy("create-digital-checkout", { packIds: PACK, items: [items[1]], pricing: "set", destination: "US", ref: "ONE", ...U }, undefined, { charge: { ...fee.charge, created: NOW - 4 * 86400 } }); await q("update print_orders set status='pending', shipping_address=null where stripe_session_id=$1", [N9]);
eq("net: prints that never go through stop waiting after 3 days", [(await sync()).waiting, (await rows(N9)).map((r) => [r.kind, r.b]), (await q("select problem p from payout_orders where session_id=$1", [N9]))[0].p.slice(0, 23)], [0, [["digital", 950]], "This order was paid, bu"]);
const N10 = await buy("create-digital-checkout", { packIds: PACK, ref: "ONE", ...U }, undefined, fee), gone = st.sessions[N10]; delete st.sessions[N10];
eq("net: rates can't change while an order can't be read", (await adm("save_settings", { ...RATES, referral_print_pct: 5, is_on: true })).s, 409);
st.sessions[N10] = gone; await sync(); eq("net: then it counts at the old rate", (await rows(N10)).map((r) => [r.b, r.a]), [[950, 285]]);
await adm("save_settings", { ...RATES, is_on: false });

// Every cent Stripe was asked to send is on the record, and no other.
eq("books balance", (await q("select (select sum(amount_cents) from payout_transfers where status='sent')::int a, (select sum(amount_cents) from payout_earnings where status='paid')::int b"))[0], (() => { const t = st.transfers.reduce((x, y) => x + +y.amount, 0); return { a: t, b: t }; })());

console.error = log;
await Deno.remove(tmp, { recursive: true });
console.log(`${n - bad} of ${n} checks passed`);
Deno.exit(bad ? 1 : 0);
