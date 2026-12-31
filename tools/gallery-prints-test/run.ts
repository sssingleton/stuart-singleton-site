// Tests client gallery print orders and the price emails: the real checkout and quote-sweep files, with a pretend database, Stripe,
// Prodigi and mail. Nothing leaves this computer.   npx deno@2 run -A tools/gallery-prints-test/run.ts
// deno-lint-ignore-file no-explicit-any
const ROOT = new URL("../../", import.meta.url).pathname, SNAP = ROOT + "_edge_fn_snapshots/";
let n = 0, bad = 0;
const eq = (name: string, got: unknown, want: unknown) => { n++; if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); } };

// ── a pretend database ──
const product = (sku: string, price_cents: number, set_price_cents: number, short_in: number, long_in: number, countries: string[]) => ({ sku, label: sku, price_cents, set_price_cents, attributes: {}, option_attributes: sku.includes("CFPM") ? { color: ["black"] } : {}, short_in, long_in, ratio: long_in / short_in, min_dpi: 200, countries, active: true, channel: "public", shipping_method: "Standard", quote_sweep: true });
const P812 = "GLOBAL-FAP-8X12", FRAME = "GLOBAL-CFPM-MOTH-8X12";
const fresh = () => ({
  print_products: [product(P812, 4500, 3100, 8, 12, ["US", "GB"]), product(FRAME, 11900, 11000, 8, 12, ["US", "GB"])],
  prodigi_quotes: [P812, FRAME].flatMap((sku) => ["US", "GB", "CA"].map((country) => ({ sku, country, ok: true, items_cents: 900, shipping_cents: country === "US" ? 1000 : 700, tax_cents: 0, total_cents: 1900, cost_cents: 1900, quoted_at: "2026-01-01T00:00:00Z" }))),
  shipping_surcharges: [{ sku: FRAME, country: "CA", fee_cents: 4000, target_margin: 0.34, auto: true }],
  client_galleries: [{ id: "g1", slug: "one", access_code: "CODE", is_active: true, expires_at: "2099-01-01" }, { id: "g2", slug: "two", access_code: "CODE", is_active: true, expires_at: "2099-01-01" }],
  client_gallery_photos: [{ id: "a", gallery_id: "g1", width: 6000, height: 4000 }, { id: "locked", gallery_id: "g1", width: 6000, height: 4000 }, { id: "other", gallery_id: "g2", width: 6000, height: 4000 }],
  client_gallery_unlocks: [{ id: 1, photo_id: "a" }, { id: 2, photo_id: "other" }],
  photos: [{ id: 1, src: "https://x/1.jpg", for_sale: true }], photo_assets: [{ photo_id: 1, variant: "print-master", width: 7200, height: 4800 }],
  print_orders: [], app_job_tokens: [{ name: "quote-sweep", token: "t" }], price_sweep_log: [],
}) as Record<string, any[]>;
let db = fresh(), ids = 0;
class Q {
  f: ((r: any) => boolean)[] = []; op = "read"; val: any; one = false; from = 0; to = 1e9; sort: [string, boolean][] = [];
  constructor(public t: string) {}
  select() { return this; } insert(v: any) { this.op = "insert"; this.val = v; return this; } update(v: any) { this.op = "update"; this.val = v; return this; } upsert(v: any) { this.op = "upsert"; this.val = v; return this; }
  eq(c: string, v: any) { this.f.push((r) => String(r[c]) === String(v)); return this; } in(c: string, v: any[]) { this.f.push((r) => v.includes(r[c])); return this; }
  not(c: string) { this.f.push((r) => r[c] != null); return this; } is(c: string) { this.f.push((r) => r[c] == null); return this; } gte(c: string, v: any) { this.f.push((r) => r[c] >= v); return this; }
  order(c: string, o?: any) { this.sort.push([c, o?.ascending !== false]); return this; } range(a: number, b: number) { this.from = a; this.to = b; return this; } limit(k: number) { this.to = k - 1; return this; }
  single() { this.one = true; return this; } maybeSingle() { this.one = true; return this; }
  then(a: any, b: any) {
    const rows = db[this.t]; if (!rows) throw new Error("no table " + this.t);
    let hit = rows.filter((r) => this.f.every((g) => g(r)));
    if (this.op === "insert") for (const v of [this.val].flat()) rows.push({ id: ++ids, at: new Date().toISOString(), emailed_at: null, ...v });
    if (this.op === "update") hit.forEach((r) => Object.assign(r, this.val));
    if (this.op === "upsert") for (const v of this.val) { const r = rows.find((x) => x.sku === v.sku && x.country === v.country); r ? Object.assign(r, v) : rows.push(v); }
    for (const [c, up] of [...this.sort].reverse()) hit = [...hit].sort((x, y) => (x[c] < y[c] ? -1 : x[c] > y[c] ? 1 : 0) * (up ? 1 : -1));
    hit = hit.slice(this.from, this.to + 1).map((r) => ({ ...r }));
    return Promise.resolve({ data: this.one ? hit[0] ?? null : hit, error: null }).then(a, b);
  }
}
(globalThis as any).__client = () => ({ from: (t: string) => new Q(t), rpc: () => Promise.resolve({ data: true, error: null }) });

// ── the outside world ──
let stripe: Record<string, string>[] = [], mail: any[] = [], items = 9, ship = 10, quotesFail = false;
globalThis.fetch = ((u: any, o: any = {}) => {
  const url = new URL(String(u)), R = (b: any, s = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: s }));
  if (url.host === "api.stripe.com") { stripe.push(Object.fromEntries(new URLSearchParams(o.body))); return R({ id: "cs_" + stripe.length, url: "https://pay" }); }
  if (url.host === "api.resend.com") { mail.push(JSON.parse(o.body)); return R({ id: "m" }); }
  if (url.host === "api.prodigi.com") return quotesFail ? R({ outcome: "bad" }, 400) : R({ outcome: "Created", quotes: [{ costSummary: { items: { amount: String(items) }, shipping: { amount: String(ship) }, totalCost: { amount: String(items + ship) }, totalTax: { amount: "0" } } }] });
  throw new Error("unexpected call to " + url.host);
}) as any;
for (const k of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "STRIPE_SECRET_KEY", "PRODIGI_API_KEY", "RESEND_API_KEY"]) Deno.env.set(k, "https://x.test");

const fns: Record<string, (r: Request) => Promise<Response>> = {}, tmp = await Deno.makeTempDir();
async function load(name: string, from: string) {
  const dir = `${tmp}/${name}`; await Deno.mkdir(dir);
  const files = from.endsWith(".ts") ? [[SNAP + from, "index.ts"]] : [...Deno.readDirSync(SNAP + from)].map((f) => [`${SNAP + from}/${f.name}`, f.name]);
  for (const [src, f] of files) await Deno.writeTextFile(`${dir}/${f}`, (await Deno.readTextFile(src)).replace(/^import "jsr:.*$/m, "").replace(/^import \{ createClient \}.*$/m, "const createClient = (globalThis as any).__client;").replace("Deno.serve(", "(globalThis as any).__serve("));
  (globalThis as any).__serve = (h: any) => fns[name] = h; await import(`file://${dir}/index.ts`);
}
for (const v of ["v40", "v42", "v43"]) await load(v, "create-checkout-session." + v);
await load("sweep3", "quote-sweep.v3.ts"); await load("sweep4", "quote-sweep.v4.ts");
const call = async (fn: string, body: any, headers: any = {}) => {
  const [l, e] = [console.log, console.error]; console.log = console.error = () => {};
  try { const r = await fns[fn](new Request("https://x", { method: "POST", body: JSON.stringify(body), headers })); return { s: r.status, ...(await r.json()) }; } finally { console.log = l; console.error = e; }
};

// ── 1. The shop, and gallery pages opened before the change, are charged exactly as before ──
const U = { successUrl: "https://stuartsingleton.com/g/one?code=CODE&print=done", cancelUrl: "https://stuartsingleton.com/g/one?code=CODE" }, gallery = { slug: "one", code: "CODE" };
const shop = (sku: string, copies = 1) => ({ photoId: 1, sku, copies }), mine = (sku: string, copies = 1, id = "a") => ({ galleryPhotoId: id, sku, copies });
const same = [
  { items: [shop(P812)] }, { items: [shop(P812, 5), shop(FRAME)] }, { items: [shop(FRAME)], destination: "CA" },
  { items: [shop(P812)], pricing: "set", destination: "US" }, { items: [shop(P812, 3), shop(FRAME)], pricing: "set", destination: "GB" }, { items: [shop(P812)], pricing: "set" }, { items: [shop(P812)], pricing: "set", destination: "BR" },
  { items: [mine(P812)], gallery }, { items: [mine(P812, 3), mine(FRAME)], gallery }, { items: [mine(P812)], gallery: { slug: "one", code: "NO" } },
];
for (const v of ["v42", "v43"]) for (const b of same) for (const quoteOnly of [true, false]) {
  const run = async (fn: string) => { db = fresh(); stripe = []; ids = 0; const r = await call(fn, { ...U, ...b, quoteOnly }); return [r, stripe, db.print_orders.map(({ at: _, ...o }) => o)]; };
  eq(`${v} same as v40: ${JSON.stringify(b)} ${quoteOnly}`, await run(v), await run("v40"));
}

// ── 2. Gallery orders at shop prices ──
for (const v of ["v42", "v43"]) {
  db = fresh(); stripe = [];
  const quote = (b: any) => call(v, { ...U, gallery, pricing: "set", quoteOnly: true, ...b });
  const sum = (r: any) => [r.s, r.subtotal, r.shippingCents, r.amountTotal, r.bulkPct];
  eq("v40 refused these", (await call("v40", { ...U, gallery, pricing: "set", quoteOnly: true, destination: "US", items: [mine(P812)] })).s, 400);
  eq("US: $31 + $10 shipping and its tax, rounded up", sum(await quote({ destination: "US", items: [mine(P812)] })), [200, 3100, 1100, 4200, 0]);
  eq("UK: $31 + $7", sum(await quote({ destination: "GB", items: [mine(P812)] })), [200, 3100, 700, 3800, 0]);
  eq("same total as the shop", sum(await quote({ destination: "US", items: [mine(P812, 5), mine(FRAME)] })), sum(await call(v, { ...U, pricing: "set", quoteOnly: true, destination: "US", items: [shop(P812, 5), shop(FRAME)] })));
  eq("paper discount, frame at full price", sum(await quote({ destination: "US", items: [mine(P812, 3), mine(FRAME)] })), [200, 2635 * 3 + 11000, 1100, 2635 * 3 + 11000 + 1100, 15]);
  eq("no country yet", sum(await quote({ items: [mine(P812)] })), [200, 3100, null, 3100, 0]);
  eq("a country the lab has no price for", (await quote({ destination: "BR", items: [mine(P812)] })).s, 422);
  eq("checkout needs a country", (await quote({ quoteOnly: false, items: [mine(P812)] })).s, 400);
  eq("wrong code, locked photo, another gallery's photo, shop photo", [(await quote({ destination: "US", gallery: { slug: "one", code: "NO" }, items: [mine(P812)] })).s, (await quote({ destination: "US", items: [mine(P812, 1, "locked")] })).s, (await quote({ destination: "US", items: [mine(P812, 1, "other")] })).s, (await quote({ destination: "US", items: [shop(P812)] })).s], [404, 403, 404, 400]);
  eq("none of that reached Stripe", stripe.length, 0);
  await quote({ quoteOnly: false, destination: "GB", items: [mine(P812, 2), { ...mine(FRAME), frameColor: "white" }] });
  const b = stripe[0], row = db.print_orders[0];
  eq("what Stripe is asked to charge", [b["line_items[0][price_data][unit_amount]"], b["line_items[0][quantity]"], b["line_items[1][price_data][unit_amount]"], b["shipping_options[0][shipping_rate_data][fixed_amount][amount]"], b["shipping_options[0][shipping_rate_data][display_name]"], b["shipping_address_collection[allowed_countries][0]"], b["shipping_address_collection[allowed_countries][1]"], b["metadata[gallery_id]"], b["metadata[pricing]"]], ["3100", "2", "11000", "1000", "Standard shipping", "GB", undefined, "g1", "set"]);
  eq("no client photo goes to Stripe, and the buyer returns to the gallery", [Object.keys(b).some((k) => k.includes("[images]")), b.success_url], [false, U.successUrl]);
  eq("the saved order", [row.gallery_id, row.photo_id, row.amount_total, row.items.map((i: any) => [i.gallery_photo_id, i.unit_cents, i.copies, i.frame_color])], ["g1", null, 6200 + 11000 + 1000, [["a", 3100, 2, null], ["a", 11000, 1, "white"]]]);
}

// ── 3. Price emails: only a US shop sale under 50% ──
const sweep = async (fn: string) => { mail = []; const r = await call(fn, { limit: 150, countries: ["US", "GB", "CA"], skus: [P812, FRAME] }, { "x-job-token": "t" }); return { ...r, mail: mail.length, kinds: db.price_sweep_log.map((l) => l.kind).sort() }; };
Object.assign(globalThis, { setTimeout: (f: any) => (queueMicrotask(f), 0) }); // no waiting between price calls
const dear = () => { db = fresh(); items = 10; ship = 30; }; // shipping got dearer: old all-in price loses, shop price doesn't
dear(); { const r = await sweep("sweep3"); eq("v3 mailed about the old setup", [r.mail, r.kinds.includes("below_floor"), r.kinds.includes("shop_below_floor")], [1, true, false]); }
dear(); { const r = await sweep("sweep4"); eq("v4 stays quiet", [r.s, r.mail, r.kinds, r.quoted], [200, 0, [], 6]); }
eq("quotes that set shipping are still refreshed", db.prodigi_quotes.filter((q) => q.shipping_cents === 3000).length, 6);
eq("the old fee still follows the cost", db.shipping_surcharges[0].quoted_cost_cents, 4000);
db = fresh(); db.price_sweep_log = [{ id: 1, sku: P812, country: "CA", kind: "fee_changed", active: true, emailed_at: null, at: "2026-12-30" }, { id: 2, sku: P812, country: "CA", kind: "quote_failed", active: true, emailed_at: null, at: "2026-12-30" }]; items = 9; ship = 10;
eq("old rows still waiting are never mailed", (await sweep("sweep4")).mail, 0);
db = fresh(); quotesFail = true; { const r = await sweep("sweep4"); eq("a failed quote is logged, not mailed", [r.mail, r.failed, new Set(r.kinds).size === 1 && r.kinds[0]], [0, 6, "quote_failed"]); eq("and the last good price stays", db.prodigi_quotes[0].shipping_cents, 1000); } quotesFail = false;
db = fresh(); items = 18; { const r = await sweep("sweep4"); eq("US sale under 50% is mailed", [r.mail, r.kinds, /under 50%/.test(mail[0]?.subject), mail[0]?.html.includes(P812), mail[0]?.html.includes(FRAME)], [1, ["shop_below_floor"], true, true, false]); }
db.price_sweep_log.forEach((l) => l.emailed_at = new Date(Date.now() - 2 * 864e5).toISOString()); eq("not again two days later", (await sweep("sweep4")).mail, 0);
db.price_sweep_log.forEach((l) => l.at = l.emailed_at = new Date(Date.now() - 31 * 864e5).toISOString()); eq("again after a month", (await sweep("sweep4")).mail, 1);
eq("wrong token", (await call("sweep4", {}, { "x-job-token": "no" })).s, 401);

console.log(bad ? `${bad} of ${n} failed` : `all ${n} passed`); Deno.exit(bad ? 1 : 0);
