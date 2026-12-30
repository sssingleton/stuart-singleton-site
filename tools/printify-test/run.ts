// Tests selling posters and postcards made by Printify: the real SQL in a Postgres in memory and the real checkout, order and
// tracking functions, with a pretend Stripe, Prodigi, Printify and mail. Nothing leaves this computer and nothing is ordered.
//   npx deno@2 run -A tools/printify-test/run.ts
// deno-lint-ignore-file no-explicit-any
import { PGlite } from "npm:@electric-sql/pglite@0.6.4";

const ROOT = new URL("../../", import.meta.url).pathname, SNAP = ROOT + "_edge_fn_snapshots/";
const pg = new PGlite();
let n = 0, bad = 0;
const eq = (name: string, got: unknown, want: unknown) => { n++; if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); } };
const q = async (sql: string, p: any[] = []) => (await pg.query(sql, p)).rows as any[];

await pg.exec(`
create table photos (id bigint primary key, src text, title text, for_sale boolean default true);
create table photo_assets (id bigint generated always as identity, photo_id bigint, variant text, bucket text default 'photos-masters', path text, width int, height int, is_print_default boolean default true, created_at timestamptz default now());
create table print_orders (id uuid primary key default gen_random_uuid(), photo_id bigint, sku text, frame_color text, copies int, stripe_session_id text unique, stripe_payment_intent text, prodigi_order_id text, status text default 'pending',
  customer_email text, shipping_name text, shipping_address jsonb, amount_total int, currency text, error_detail text, tracking_number text, tracking_url text, carrier text, shipped_at timestamptz, tracking_email_sent_at timestamptz, items jsonb, gallery_id uuid, ref_person uuid);
create table print_products (sku text primary key, family text, label text, price_cents int check (price_cents > 0), short_in numeric, long_in numeric, ratio numeric, min_dpi int, attributes jsonb, option_attributes jsonb, countries text[],
  channel text check (channel in ('public','client','both')), shipping_method text, active boolean, sort int, notes text, created_at timestamptz default now(), updated_at timestamptz default now(), quote_sweep boolean default false, set_price_cents int);
create table prodigi_quotes (sku text, country text, ok boolean not null default false, items_cents int, shipping_cents int, tax_cents int, total_cents int, cost_cents int, carrier text, ships_from text, method text, error text, quoted_at timestamptz not null default now(), primary key (sku, country));
create table shipping_surcharges (sku text, country text, fee_cents int);
create function print_order_check(p_items jsonb) returns table (photo_id bigint, title text, why text) language sql as 'select 0::bigint, null::text, null::text where false';
insert into photos values (1,'https://x/1.jpg','Tall'),(2,'https://x/2.jpg','Wide'),(3,'https://x/3.jpg','Four by three'),(4,'https://x/4.jpg','Square');
insert into photo_assets (photo_id,variant,path,width,height) values (1,'print-master','1.jpg',4800,7200),(2,'print-master','2.jpg',7200,4800),(3,'print-master','3.jpg',6000,4500),(4,'print-master','4.jpg',5000,5000);
insert into print_products (sku,family,label,price_cents,set_price_cents,short_in,long_in,ratio,min_dpi,attributes,option_attributes,countries,channel,shipping_method,active,quote_sweep) values
 ('GLOBAL-FAP-8X12','paper','Paper 8x12',4500,3100,8,12,1.5,200,'{"paperType":"EMA"}','{}','{US,CA,DE}','public','Standard',true,true),
 ('GLOBAL-BLP-8X12','poster','Poster — 8×12"',3500,2100,8,12,1.5,150,'{"paperType":"Silk"}','{}','{US,DE}','public','Standard',true,true),
 ('GLOBAL-BLP-12X18','poster','Poster — 12×18"',3900,2400,12,18,1.5,150,'{"paperType":"Silk"}','{}','{US,DE}','public','Standard',true,true),
 ('GLOBAL-BLP-16X24','poster','Poster — 16×24"',4500,3000,16,24,1.5,150,'{"paperType":"Silk"}','{}','{US,DE}','public','Standard',true,true),
 ('GLOBAL-BLP-24X36','poster','Poster — 24×36"',100,null,24,36,1.5,150,'{"paperType":"Silk"}','{}','{}','public','Standard',false,false);
insert into prodigi_quotes (sku,country,ok,items_cents,shipping_cents,tax_cents,total_cents,cost_cents) select s,c,true,500,1000,0,1500,1650 from unnest('{GLOBAL-FAP-8X12,GLOBAL-BLP-8X12,GLOBAL-BLP-12X18,GLOBAL-BLP-16X24}'::text[]) s, unnest('{US,CA,DE}'::text[]) c;`);
const sql = (f: string) => Deno.readTextFile(`${ROOT}_sql/2026-12-30-printify${f}.sql`);

class Q {
  w: string[] = []; p: any[] = []; ins: any = null; set: any = null; one = 0; ord: string[] = []; cols = "*";
  constructor(public t: string) {}
  v(x: any) { this.p.push(x && typeof x === "object" && !(x instanceof Date) ? JSON.stringify(x) : x); return "$" + this.p.length; }
  select(c = "*") { this.cols = c; return this; } insert(o: any) { this.ins = o; return this; } update(o: any) { this.set = o; return this; }
  eq(c: string, x: any) { this.w.push(`${c}::text = ${this.v(x)}::text`); return this; }
  in(c: string, x: any[]) { this.w.push(`${c}::text = any(array(select jsonb_array_elements_text(${this.v(x.map(String))}::jsonb)))`); return this; }
  not(c: string) { this.w.push(`${c} is not null`); return this; }
  order(c: string, o?: any) { this.ord.push(`${c} ${o?.ascending === false ? "desc" : "asc"}`); return this; }
  single() { this.one = 2; return this; } maybeSingle() { this.one = 1; return this; }
  async run() {
    try {
      let r: any[];
      if (this.ins) { const k = Object.keys(this.ins); r = await q(`insert into ${this.t} (${k}) values (${k.map((x) => this.v(this.ins[x]))}) returning *`, this.p); }
      else if (this.set) { if (saveDown && "printify_order_id" in this.set) throw new Error("db down"); const s = Object.keys(this.set).map((k) => `${k}=${this.v(this.set[k])}`); r = await q(`update ${this.t} set ${s} where ${this.w.join(" and ")} returning *`, this.p); }
      else r = await q(`select ${this.cols} from ${this.t} ${this.w.length ? "where " + this.w.join(" and ") : ""} ${this.ord.length ? "order by " + this.ord : ""}`, this.p);
      return { data: this.one ? r[0] ?? null : r, error: null };
    } catch (e) { return { data: null, error: { message: (e as Error).message } }; }
  }
  then(a: any, b: any) { return this.run().then(a, b); }
}
let saveDown = false;
(globalThis as any).__client = () => ({
  from: (t: string) => new Q(t),
  rpc: async (f: string, a: any) => ({ data: f === "print_order_check" ? await q("select * from print_order_check($1)", [JSON.stringify(a.p_items)]) : null, error: null }),
  storage: { from: () => ({ createSignedUrl: (p: string) => Promise.resolve({ data: { signedUrl: "https://signed/" + p }, error: null }) }) },
});

// The outside world. `mode` makes one of the printers misbehave.
let mode = "", calls: { to: string; path: string; method: string; body: any }[] = [], made = 0;
const orders: Record<string, any> = {};
globalThis.fetch = (async (u: any, o: any = {}) => {
  const url = new URL(String(u)), R = (b: any, s = 200) => new Response(JSON.stringify(b), { status: s }), to = url.host.split(".").slice(-2)[0], path = url.pathname, method = o.method ?? "GET";
  const body = typeof o.body === "string" ? (o.body.startsWith("{") ? JSON.parse(o.body) : Object.fromEntries(new URLSearchParams(o.body))) : null;
  calls.push({ to, path, method, body });
  if (to === "stripe") return R({ id: "cs_" + ++made, url: "https://pay" });
  if (to === "resend") return R({ id: "m" });
  if (to === "prodigi" && path.endsWith("/quotes")) return R({ outcome: "Created", quotes: [{ costSummary: { items: { amount: "10" }, shipping: { amount: "12" }, totalCost: { amount: "22" }, totalTax: { amount: "0" } } }] });
  if (to === "prodigi") return mode === "prodigi-no" ? R({ outcome: "bad" }, 400) : R({ order: { id: "ord_" + ++made } });
  if (to === "printify") {
    if (path === "/v1/shops/30258837/orders.json" && method === "POST") {
      if (mode === "no") return R({ status: "error", message: "bad address" }, 400);
      if (mode === "500") return R({}, 500);
      if (mode === "lost") throw new Error("reply lost");
      const id = "pfy" + String(++made).padStart(8, "0"); orders[id] = { id, status: "on-hold" }; return R({ id });
    }
    const id = path.match(/orders\/(\w+)/)?.[1] ?? "";
    if (path.endsWith("send_to_production.json")) { if (mode === "no-release") return R({ message: "payment" }, 400); orders[id].status = "sending-to-production"; return R({ id }); }
    return orders[id] ? R(orders[id]) : R({}, 404);
  }
  throw new Error("unexpected call to " + url.host);
}) as any;

for (const [k, v] of Object.entries({ SUPABASE_URL: "https://sb.test", SUPABASE_SERVICE_ROLE_KEY: "s", STRIPE_SECRET_KEY: "s", PRODIGI_API_KEY: "p", PRINTIFY_API_KEY: "p", PRINTIFY_WEBHOOK_SECRET: "shh", RESEND_API_KEY: "r", OWNER_EMAIL: "owner@example.com" })) Deno.env.set(k, v);
Deno.env.delete("STRIPE_WEBHOOK_SECRET"); Deno.env.delete("META_CAPI_TOKEN");
const fns: Record<string, (r: Request) => Promise<Response>> = {}, tmp = await Deno.makeTempDir();
async function load(name: string, from: string) {
  const dir = `${tmp}/${name}`; await Deno.mkdir(dir);
  const files = from.endsWith(".ts") ? [[SNAP + from, "index.ts"]] : [...Deno.readDirSync(SNAP + from)].map((f) => [`${SNAP + from}/${f.name}`, f.name]);
  for (const [src, f] of files) await Deno.writeTextFile(`${dir}/${f}`, (await Deno.readTextFile(src)).replace(/^import "jsr:.*$/m, "").replace(/^import \{ createClient \}.*$/m, "const createClient = (globalThis as any).__client;").replace("Deno.serve(", "(globalThis as any).__serve("));
  (globalThis as any).__serve = (h: any) => fns[name] = h; await import(`file://${dir}/index.ts`);
}
await load("v40", "create-checkout-session.v40"); await load("checkout", "create-checkout-session.v41");
await load("w34", "stripe-webhook.v34.ts"); await load("webhook", "stripe-webhook.v35.ts"); await load("shipping", "printify-shipping.v1.ts");
const log = console.log, quiet = async <T>(f: () => Promise<T>) => { const [e, w] = [console.error, console.warn]; console.log = console.error = console.warn = () => {}; try { return await f(); } finally { console.log = log; console.error = e; console.warn = w; } };

const it = (photoId: number, sku: string, copies = 1) => ({ photoId, sku, copies, variant: "print-master" });
const POSTER = "GLOBAL-BLP-12X18", PAPER = "GLOBAL-FAP-8X12", CARDS = "PF-POSTCARD-10";
const ask = async (items: any[], destination?: string, extra: any = {}, fn = "checkout") => {
  calls = [];
  const r = await quiet(() => fns[fn](new Request("https://x", { method: "POST", body: JSON.stringify({ items, pricing: "set", destination, quoteOnly: true, successUrl: "x", cancelUrl: "x", ...extra }) })));
  return { s: r.status, ...(await r.json()) };
};
const ship = async (items: any[], to: string) => { const r = await ask(items, to); return r.s === 200 ? r.shippingCents : r.s; };
const US = { line1: "1 Test St", line2: "Apt 2", city: "Nashville", state: "TN", postal_code: "37203", country: "US" };
const deliver = async (sid: string, fn = "webhook") => {
  calls = [];
  const r = await quiet(() => fns[fn](new Request("https://x", { method: "POST", body: JSON.stringify({ type: "checkout.session.completed", data: { object: { id: sid, metadata: { kind: "print" }, payment_intent: "pi", amount_total: 4500, currency: "usd", customer_details: { email: "buyer@example.com" }, shipping_details: { name: "Test Q Buyer", address: US } } } }) }))).catch(() => null);
  const row = (await q("select * from print_orders where stripe_session_id=$1", [sid]))[0];
  return { http: r?.status ?? 500, status: row.status, row, prodigi: calls.filter((c) => c.to === "prodigi" && c.path.endsWith("/orders")), created: calls.filter((c) => c.to === "printify" && c.path.endsWith("/orders.json")), released: calls.filter((c) => c.path.endsWith("send_to_production.json")).length,
    mail: calls.filter((c) => c.to === "resend").map((c) => c.body.to[0] === "buyer@example.com" ? "buyer" : "owner") };
};
const buy = async (items: any[], fn = "webhook") => {
  const r = await ask(items, "US", { quoteOnly: false }); if (r.s !== 200) throw new Error(JSON.stringify(r));
  return deliver("cs_" + made, fn);
};
const short = (o: any) => [o.status, o.prodigi.length, o.created.length, o.released, o.mail.join()];

// ── 1. Columns added, not switched on: nothing changes ──
await pg.exec(await sql("")); await pg.exec(await sql(""));
for (const [items, to] of [[[it(1, POSTER)], "US"], [[it(1, POSTER, 3), it(1, PAPER)], "DE"], [[it(1, PAPER, 5)], "US"], [[it(1, POSTER)], undefined], [[it(1, POSTER)], "JP"], [[it(1, CARDS)], "US"], [[it(1, "GLOBAL-BLP-24X36")], "US"], [[it(4, POSTER)], "US"]] as any[]) eq(`off: same answer as v40 (${JSON.stringify(items)} ${to})`, await ask(items, to), await ask(items, to, {}, "v40"));
{ const a = await buy([it(1, POSTER), it(2, PAPER)]); eq("off: everything goes to Prodigi", short(a), ["submitted", 1, 0, 0, "buyer,owner"]);
  const b = await buy([it(1, POSTER), it(2, PAPER)], "w34"); const strip = (o: any) => JSON.stringify(o.prodigi[0].body).replaceAll(o.row.stripe_session_id, "SID"); eq("off: and it is the same order as v34 sends", strip(a), strip(b)); }

// ── 2. Switched on: prices and shipping ──
const before = await q("select sku,label,price_cents,set_price_cents,countries,attributes,active,quote_sweep,printify from print_products order by sku");
await pg.exec(await sql("-on")); await pg.exec(await sql("-on"));
eq("prices", (await q("select sku,set_price_cents s,price_cents p,active a from print_products where printify is not null order by sku like 'PF%', price_cents")).map((r) => [r.sku, r.s, r.p, r.a]),
  [["GLOBAL-BLP-8X12", 2300, 3000, true], [POSTER, 2500, 3200, true], ["GLOBAL-BLP-16X24", 2700, 3400, true], ["GLOBAL-BLP-24X36", 4900, 6300, true], [CARDS, 3200, 3900, true], ["PF-POSTCARD-30", 4200, 5300, true], ["PF-POSTCARD-50", 5600, 6900, true]]);
eq("one poster", [await ship([it(1, POSTER)], "US"), await ship([it(1, POSTER)], "CA"), await ship([it(1, POSTER)], "DE"), await ship([it(1, POSTER)], "GB")], [700, 1300, 1600, 1300]);
eq("no Prodigi quote is asked for a Printify cart", (await ask([it(1, POSTER, 4)], "US"), calls.length), 0);
eq("more posters share a tube", [await ship([it(1, POSTER, 2)], "US"), await ship([it(1, POSTER), it(2, "GLOBAL-BLP-24X36", 2)], "US")], [800, 1600]);
eq("24x36 can't go to Canada", [await ship([it(1, "GLOBAL-BLP-24X36")], "CA"), await ship([it(1, "GLOBAL-BLP-24X36")], "DE")], [422, 1400]);
eq("postcards", [await ship([it(1, CARDS)], "US"), await ship([it(1, CARDS, 2)], "US"), await ship([it(1, CARDS)], "CA"), await ship([it(1, "PF-POSTCARD-50")], "US")], [700, 1000, 422, 1300]);
eq("posters and postcards are two parcels", await ship([it(1, POSTER), it(1, CARDS)], "US"), 1400);
{ const r = await ask([it(1, PAPER), it(1, POSTER)], "US"); eq("a mixed cart pays both printers", [r.shippingCents, r.shippingSource, r.amountTotal], [Math.ceil((1000 * 1.0976 + 699) / 100) * 100, "table+printify", 3100 + 2500 + 1800]); }
{ const r = await ask([it(1, PAPER, 2), it(1, POSTER)], "US"); eq("Prodigi is only asked about its own part", [r.shippingSource, calls.map((c) => c.body.items.map((x: any) => x.sku))], ["live+printify", [[PAPER]]]); }
eq("countries a mixed cart can go to", (await ask([it(1, PAPER), it(1, POSTER)])).allowedCountries, ["CA", "DE", "US"]);
eq("postcards keep any cart in the US", (await ask([it(1, PAPER), it(1, CARDS)])).allowedCountries, ["US"]);
eq("postcards never count toward the paper discount", [(await ask([it(1, CARDS, 5)], "US")).bulkPct, (await ask([it(1, PAPER, 2), it(1, CARDS, 5)], "US")).bulkPct], [0, 0]);
eq("cards are trimmed: 3:2 and 4:3 yes, square no", [(await ask([it(2, CARDS)], "US")).s, (await ask([it(3, CARDS)], "US")).s, (await ask([it(4, CARDS)], "US")).s], [200, 200, 422]);
eq("posters still never crop", (await ask([it(3, POSTER)], "US")).s, 422);
eq("an unknown pack", (await ask([it(1, "PF-POSTCARD-20")], "US")).s, 400);
eq("a checkout without a country is refused", (await ask([it(1, POSTER)], undefined, { quoteOnly: false })).s, 400);
{ await ask([it(1, POSTER), it(1, CARDS, 2)], "US", { quoteOnly: false }); const b = calls[0].body; const row = (await q("select * from print_orders where stripe_session_id=$1", ["cs_" + made]))[0];
  eq("what Stripe is asked to charge", [b["line_items[0][price_data][unit_amount]"], b["line_items[1][price_data][unit_amount]"], b["line_items[1][quantity]"], b["line_items[1][price_data][product_data][name]"], b["shipping_options[0][shipping_rate_data][fixed_amount][amount]"], b["shipping_address_collection[allowed_countries][0]"], b["shipping_address_collection[allowed_countries][1]"]], ["2500", "3200", "2", 'Postcards, pack of 10 — 4.25×5.5"', "1700", "US", undefined]);
  eq("the order row adds up", row.amount_total, 2500 + 6400 + 1700); }
eq("what a sale costs is on file for payouts", (await q("select items_cents i, cost_cents c, carrier from prodigi_quotes where sku=$1 and country='US'", [CARDS]))[0], { i: 1073, c: 1772, carrier: "Printify" });

// ── 3. Paid orders ──
{ const a = await buy([it(1, POSTER, 2)]); eq("a poster goes to Printify only, and is released", short(a), ["submitted", 0, 1, 1, "buyer,owner"]);
  const b = a.created[0].body; eq("the line", b.line_items, [{ print_provider_id: 99, blueprint_id: 1697, variant_id: 116646, quantity: 2, print_areas: { front: [{ src: "https://signed/1.jpg", x: 0.5, y: 0.5, scale: 1, angle: 0 }] } }]);
  eq("the address", b.address_to, { first_name: "Test", last_name: "Q Buyer", email: "buyer@example.com", phone: "", country: "US", region: "TN", address1: "1 Test St", address2: "Apt 2", city: "Nashville", zip: "37203" });
  eq("reference, method, no Printify mail", [b.external_id, b.shipping_method, b.send_shipping_notification], [a.row.stripe_session_id, 1, false]);
  eq("saved", a.row.printify_order_id, Object.keys(orders).at(-1));
  eq("the same event again does nothing", short(await deliver(a.row.stripe_session_id)), ["submitted", 0, 0, 0, ""]); }
{ const l = (await buy([it(2, POSTER), it(1, CARDS), it(2, CARDS), it(3, "PF-POSTCARD-30")])).created[0].body.line_items; eq("which way round each photo prints", l.map((x: any) => [x.variant_id, x.print_areas.front[0].angle]), [[116646, 90], [81771, 0], [80963, 0], [80964, 0]]);
  // Work out where the photo lands and check that no paper shows and nothing is trimmed that shouldn't be.
  const area: any = { 116646: [3630, 5445], 81771: [1350, 1725], 80963: [1725, 1350], 80964: [1725, 1350] }, px: any = { 1: [4800, 7200], 2: [7200, 4800], 3: [6000, 4500] };
  const lost = l.map((x: any, i: number) => { const [W, H] = area[x.variant_id], [w, h] = px[[2, 1, 2, 3][i]], f = x.print_areas.front[0]; let a = f.scale * W, b = a * h / w; if (f.angle) [a, b] = [b, a]; return [a >= W - 0.5 && b >= H - 0.5, Math.round((1 - (W * H) / (a * b)) * 100)]; });
  eq("the photo covers the sheet; share trimmed off, percent", lost, [[true, 0], [true, 15], [true, 15], [true, 4]]); }
{ const a = await buy([it(1, PAPER), it(1, POSTER)]); eq("a mixed order goes to both", [short(a), a.prodigi[0].body.items.length, a.created[0].body.line_items.length, !!a.row.prodigi_order_id, !!a.row.printify_order_id], [["submitted", 1, 1, 1, "buyer,owner"], 1, 1, true, true]); }

// ── 4. Things going wrong: never printed twice, never lost quietly ──
const twice = async (name: string, m: string, items: any[], first: any, second: any) => { mode = m; const a = await buy(items); mode = ""; const b = await deliver(a.row.stripe_session_id); eq(name, [short(a), short(b)], [first, second]); return [a, b]; };
await twice("Printify refuses a mixed order, then it is sent again", "no", [it(1, PAPER), it(1, POSTER)], ["error", 1, 1, 0, "owner"], ["submitted", 0, 1, 1, "buyer,owner"]);
await twice("Prodigi refuses a mixed order, then it is sent again", "prodigi-no", [it(1, PAPER), it(1, POSTER)], ["error", 1, 1, 1, "owner"], ["submitted", 1, 0, 0, "buyer,owner"]);
await twice("made but not released, then sent again", "no-release", [it(1, POSTER)], ["error", 0, 1, 1, "owner"], ["submitted", 0, 0, 1, "buyer,owner"]);
for (const m of ["lost", "500"]) await twice(`no clear answer (${m}): stays paid, Stuart is told, a resend orders nothing`, m, [it(1, PAPER), it(1, POSTER)], ["paid", 1, 1, 0, "owner"], ["paid", 0, 0, 0, "owner"]);
{ saveDown = true; const a = await buy([it(1, POSTER)]); saveDown = false; eq("its number can't be saved: same", [short(a), short(await deliver(a.row.stripe_session_id))], [["paid", 0, 1, 0, "owner"], ["paid", 0, 0, 0, "owner"]]); }
{ mode = "no-release"; const a = await buy([it(1, POSTER)]); mode = ""; orders[a.row.printify_order_id].status = "in-production"; eq("released by hand meanwhile: not released again", short(await deliver(a.row.stripe_session_id)), ["submitted", 0, 0, 0, "buyer,owner"]); }
{ mode = "no-release"; const a = await buy([it(1, POSTER)]); mode = ""; orders[a.row.printify_order_id].status = "canceled"; eq("canceled there: Stuart is told", short(await deliver(a.row.stripe_session_id)), ["error", 0, 0, 0, "owner"]); }
{ await ask([it(1, POSTER)], "US", { quoteOnly: false }); await q("update photo_assets set width=null where photo_id=1"); const a = await deliver("cs_" + made); await q("update photo_assets set width=4800 where photo_id=1"); eq("print file of unknown size: not sent", [short(a), short(await deliver(a.row.stripe_session_id))], [["error", 0, 0, 0, "owner"], ["submitted", 0, 1, 1, "buyer,owner"]]); }
{ Deno.env.delete("PRINTIFY_API_KEY"); const a = await buy([it(1, POSTER)]); Deno.env.set("PRINTIFY_API_KEY", "p"); eq("no key: not sent", short(a), ["error", 0, 0, 0, "owner"]); }
{ await pg.exec("create or replace function print_order_check(p_items jsonb) returns table (photo_id bigint, title text, why text) language sql as 'select 1::bigint, null::text, ''picture''::text'"); const a = await buy([it(1, POSTER)]);
  await pg.exec("create or replace function print_order_check(p_items jsonb) returns table (photo_id bigint, title text, why text) language sql as 'select 0::bigint, null::text, null::text where false'"); eq("the print check still stops it first", short(a), ["held", 0, 0, 0, "owner"]); }

// ── 5. Tracking ──
const hmac = async (b: string, s: string) => { const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(s), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return "sha256=" + [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(b)))].map((x) => x.toString(16).padStart(2, "0")).join(""); };
const ping = async (id: string, secret = "shh") => { calls = []; const b = JSON.stringify({ type: "order:updated", resource: { id, data: { status: "made up" } } }); const r = await quiet(async () => fns.shipping(new Request("https://x", { method: "POST", body: b, headers: { "x-pfy-signature": await hmac(b, secret) } }))); return [r.status, calls.filter((c) => c.to === "resend").map((c) => c.body.to[0] === "buyer@example.com" ? "buyer" : "owner").join()]; };
{ const a = await buy([it(1, POSTER)]), id = a.row.printify_order_id, row = async () => (await q("select status,tracking_number t,carrier c,shipped_at is not null s from print_orders where printify_order_id=$1", [id]))[0];
  eq("wrong signature", [await ping(id, "guess"), (await row()).status], [[401, ""], "submitted"]);
  eq("no signature", (await fns.shipping(new Request("https://x", { method: "POST", body: "{}" }))).status, 401);
  eq("not shipped yet: nothing is sent", [await ping(id), (await row()).status], [[200, ""], "submitted"]);
  orders[id].shipments = [{ carrier: "usps", number: "940<1>", url: "javascript:alert(1)" }]; eq("shipped", [await ping(id), await row()], [[200, "buyer"], { status: "shipped", t: "940<1>", c: "USPS", s: true }]);
  const html = calls.find((c) => c.to === "resend")!.body.html; eq("a bad link is left out and text is escaped", [html.includes("javascript"), html.includes("940&lt;1&gt;")], [false, true]);
  eq("same news again: no second email", await ping(id), [200, ""]);
  orders[id].shipments.push({ carrier: "usps", number: "941", url: "https://t/941" }); eq("a second parcel gets its own email", await ping(id), [200, "buyer"]);
  orders[id].status = "has-issues"; eq("a problem: Stuart is told once", [await ping(id), await ping(id)], [[200, "owner"], [200, ""]]);
  eq("someone else's order", await ping("pfy99999999"), [200, ""]); }
{ const a = await buy([it(1, PAPER), it(1, POSTER)]), id = a.row.printify_order_id; orders[id].shipments = [{ carrier: "ups", number: "1Z", url: "https://t/1Z" }];
  eq("mixed order: the buyer hears, Prodigi's own tracking stays free", [await ping(id), (await q("select status,tracking_number,tracking_email_sent_at,printify_tracking->'emailed' e from print_orders where printify_order_id=$1", [id]))[0]], [[200, "buyer"], { status: "submitted", tracking_number: null, tracking_email_sent_at: null, e: ["1Z"] }]); }

// ── 6. Switched off again ──
await pg.exec(await sql("-off")); await pg.exec(await sql("-off"));
eq("off: posters are as they were", (await q("select sku,label,price_cents,set_price_cents,attributes,active,quote_sweep,printify from print_products where sku like 'GLOBAL%' order by sku")), before.map(({ countries: _, ...r }) => r));
eq("off: postcards are gone from sale", (await ask([it(1, CARDS)], "US")).s, 400);
eq("off: no Printify costs left", (await q("select count(*)::int n from prodigi_quotes where carrier='Printify'"))[0].n, 0);

console.log(`${n - bad} of ${n} passed`);
Deno.exit(bad ? 1 : 0);
