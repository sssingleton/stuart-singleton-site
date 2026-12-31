# Edge function live versions (Phase 2b Step 2 — borders)
Pulled/deployed 2026-06-15 via Supabase MCP (project zbcdeglxwrappriwpxwt).

- stripe-webhook **v21** — resolvePrintAsset now takes wantVariant; resolves
  requested variant (bordered/alt-crop) → print-master → public src. Reads
  metadata.variant. Owner email shows which variant printed.
- create-checkout-session **v20** — accepts `variant`, whitelists
  (bordered|alt-crop|print-master), passes metadata[variant]; appends
  "— white border" to the line-item name for bordered. Price unchanged.
- generate-bordered — one-shot helper (list/upslot/row/reset). Used to generate
  41 ratio-preserving white-border variants. Safe to retire.

- send-booking-emails **v2** — deployed 2026-08-10. Branding only: the client
  and owner emails now use the /book paper palette (#f6f5f2 sheet on #efeee9,
  #d8d5cd hairlines, Bebas hero, Share Tech Mono labels, DM Sans body) in a
  table layout that survives Outlook. Data, guards, idempotency and send order
  are unchanged from v1. `verify_jwt` stays OFF.
  - `send-booking-emails.v1.ts` — pre-branding snapshot, restorable as-is.
  - `send-booking-emails.v2.ts` — what is live now.
  - Previews: `_booking_build/email-preview-{client,owner,call}.html`.

⚠️ These deployed fns are the source of truth; pull via MCP get_edge_function
before any redeploy. stripe-webhook.v20.ts in this folder is the PRE-borders
snapshot (kept for diff).

## vercel-analytics — v1 deployed 2026-09-03 (`verify_jwt: true`)
Admin-only proxy for the Vercel Web Analytics API, backing the Analytics
panel in /mr.manager. Checks `public.is_site_admin()` with the caller's JWT,
then forwards a whitelisted query to api.vercel.com with `VERCEL_TOKEN`
(Supabase secret — never in the client). Returns 501 `{setup:true}` until the
secret is set. Snapshot: `vercel-analytics.v1.ts`.

## stripe-webhook — v24 deployed 2026-09-03 (`verify_jwt: false`, unchanged)
Adaptive Pricing turned on in Stripe the same day. DB `amount_total` stays USD
(written by create-checkout-session, never overwritten). v24 only appends the
USD figure from `session.currency_conversion` to the buyer/owner email totals.
Diff vs v23: `_edge_fn_snapshots/stripe-webhook.v24.patch.md`. Live check:
bad signature → 400 (verification path intact).

## 2026-09-24 — Shop v2 Phase 0 (backend only, no site push needed)
- `create-checkout-session` **v29 → v30**: reads prices/labels/sizes/countries from `public.print_products` (seeded identical to v29; constants kept as fallback), refuses inactive SKUs (dead CFPM-12X16 / CFPM-16X24), countries = intersection across cart items, adds `metadata[kind]=print`. verify_jwt **false**. Parity-tested with apikey-only calls: same line items and amounts as v29.
- `stripe-webhook` **v26 → v27**: atomic claim of the order row (pending|error → paid) before Prodigi, so retries/double deliveries can't double-order; ignores sessions with metadata.kind other than print; Prodigi attributes from `print_products` (v26 rule as fallback). verify_jwt **false**. Unsigned POST → 400 Invalid signature (verified).
- Rollback: redeploy `create-checkout-session.v29.ts` / `stripe-webhook.v26.ts` with verify_jwt:false.

## 2026-10-05 — Shop v2 bulk tiers
- `create-checkout-session` **v30 → v31** (`verify_jwt: false`): `BULK_TIERS` paper only, 3+ paper copies 15% off, 5+ 20%, 10+ 25%, applied to each paper line's unit price; framed never discounts. Adds `quoteOnly:true` (returns priced lines, creates no Stripe session and no print_orders row) and `metadata[bulk_pct]`. Snapshot `create-checkout-session.v31.ts`.
- Tested apikey-only with quoteOnly: 1/2 paper = 0%, 3 = 15% ($29 → $24.65), 5 = 20%, 10 = 25%, framed untouched in mixed carts, legacy single-item body still accepted, print_orders count unchanged. The real Stripe path was NOT exercised after deploy (code after the quote return is unchanged from v30).
- 🔴 Tiers are mirrored in index.html (`BULK_TIERS`). Change both together.
- Rollback: redeploy `create-checkout-session.v30.ts` with verify_jwt:false.

## 2026-10-20 — Shop v2 Phase 2: client galleries
- **New** `client-gallery` **v2** (`verify_jwt: false`): the only public door into `/g/<slug>?code=`. Actions view / unlock / download / checkout (extra photos, Stripe `metadata.kind=gallery`) / claim / quote. Reconciles pending extra orders with Stripe on every view, so a closed tab still gets its credits. Snapshot `client-gallery.v2.ts`.
- `create-checkout-session` **v34 → v35** (`verify_jwt: false`): optional `gallery {slug, code}` + `items[].galleryPhotoId`. Photo must be in that gallery and unlocked; size gate uses the client master dims; no Stripe product image; `print_orders.photo_id` null + `gallery_id`. Without `gallery` it behaves exactly as v33/v34 (quoteOnly parity verified byte-for-byte on 4 shop carts). Snapshot `create-checkout-session.v35.ts`. (v34 live source was identical to `v33.ts`.)
- `stripe-webhook` **v30 → v31** (`verify_jwt: false`): items with `gallery_photo_id` print from the private `client-galleries` master; buyer email hero = 30-day signed clean preview; **gallery orders are never sent to Meta CAPI**. Unsigned POST → 400 verified. Snapshot `stripe-webhook.v31.ts`.
- Schema: `client_galleries.v1.sql`.
- Rollback: redeploy `create-checkout-session.v33.ts` / `stripe-webhook.v30.ts` with verify_jwt:false.
- Front end: `g.html` (rewrite `/g/:slug`), `gallery-admin.html` (rewrite `/mr.manager/galleries`), X-Robots-Tag noindex headers, robots `Disallow: /g/`.
- 2026-10-26 `client-gallery` **v2 → v3**: admin preview. `preview:true` + an admin Supabase JWT opens a draft/expired gallery read-only (only view/quote; unlock/checkout/claim/download → 403) and adds a signed `clean` URL per photo so g.html can simulate unlocks. Without `preview` behaviour is unchanged (draft = 404 for everyone). Non-admin/no/junk token → 401. Snapshot `client-gallery.v3.ts`; rollback = `client-gallery.v2.ts`.
- 2026-10-26 `client-gallery` **v3 → v4**: edit requests. `request_edit` (unlocked photos only; free while under `free_edits`, else Stripe `edit_price_cents`, order kind=edits), `pay_edit`, `cancel_edit`; settle marks paid requests open; Stuart emailed per request; `admin_edit_done` (admin JWT) emails the client. view adds `edits` and numbers edited versions with their original. Snapshot `client-gallery.v4.ts`; rollback `client-gallery.v3.ts` (page then just hides edits).

## 2026-11-25 — Security audit
- `generate-bordered` **v11 → v12**: was fully unauthenticated (list = signed URLs to every print master, upslot/row = plant files and photo_assets rows that checkout would print, reset = delete all bordered). Now admin JWT only (`is_site_admin()`); `row` path must come from `upslot`. Not called by the site.
- `notify-request-listed` **v11 → v12**: admin JWT only, CORS locked to stuartsingleton.com, sends only if the photo is for sale, photo_src must be our storage URL and is escaped. index.html now sends the session token. (The v12 header comment says "sends once (notified_at)"; that guard was NOT added — accepting twice emails twice.)
- `prodigi-shipping-callback` **v9 → v10**: callback body is untrusted; only the `ord_…` id is read, the order is re-fetched from the Prodigi API and its tracking used. Forged/unknown ids are ignored. Email fields escaped, tracking URL must be http(s). Verified: forged tracking on ord_14245560 did not overwrite the real one.
- Old v11/v9 source was not snapshotted (the comments in the new code that point at `.v11.ts` / `.v9.ts` files are wrong). Rolling back would reopen the holes, so don't.
- DB migration `security_audit_2026_11_25`: RLS on `photos_tags_backup_20260912`; `photos-masters` SELECT now admin-only (was any signed-in user, and public sign-up is on); `print_requests` insert refuses markup in email/photo_src; `set_updated_at` search_path; EXECUTE revoked on trigger-only SECURITY DEFINER functions.

## 2026-12-07 — agent photo library
- **New** `agent-photos` **v1** (`verify_jwt: false`, token = `app_job_tokens` name `agent-photos`, header `x-agent-token`). Private door for the photos Worker (photos.stuartsingleton.com, code in the 137-lofi-mcp repo under `photos/`). Actions: `catalog` (only `photos.agent_library = true` and not hidden; Tennessee / area-* photos get a broad area only), `master_url` (10-min signed print-master URL), `checkout` (Stripe, prices fixed in the function: commercial $175, extended $499, `metadata.kind=agent_photo` so stripe-webhook ignores it), `session_status`, `notify_request` (emails Stuart). Uses `AGENT_STRIPE_SECRET_KEY` if set (test key), else `STRIPE_SECRET_KEY`. Snapshot `agent-photos/index.ts`. Schema `_sql/2026-12-07-agent-library.sql`.
- /mr.manager photo list: new "agent" toggle per photo + "Agent Library" filter; warns before adding a photo with people in it.
- 2026-12-07 `agent-photos` **v1 → v2** (`verify_jwt: false`): fixed $175/$499 prices removed. Tiers `single_use` / `standard` / `extended` come from `public.license_tiers` (`_sql/2026-12-07-license-tiers.sql`, prices NULL until Stuart sets them). `catalog` returns `tiers`; `checkout` refuses an inactive tier (409 "tier not offered") or a NULL price (409 "price not set"), still only for `agent_library` photos. New `expire_session`. `metadata.test=1` when the Worker marks a test checkout. Rollback = v1 source in git history of `agent-photos/index.ts`.
- /mr.manager: toggle renamed **"MCP License ✓"** (next to For Sale, own column `photos.agent_library`, separate from print sales), badge "MCP license", filter "MCP License", and a tier panel under the filter row (prices blank = "not set"; Save prices writes `license_tiers.price_cents`).
- 2026-12-07 `agent-photos` **v2 → v3**: test checkouts (`body.test === true`, from admin is_test keys only) set `allow_promotion_codes=true` so a one-time 100% off code can be used for the paid test. Normal checkouts unchanged.

## 2026-12-13 — drops never go up for sale
- `photo-drop-intake` **v5 → v6**: new photos are always inserted with `for_sale = false`. Before, `folder = 'print'` set `for_sale = true`, which listed every print-folder drop in the shop (the Dec 10 San Juan drop, ids 682–737, and the first part of the Dec 13 masters backlog). Stuart: for sale is chosen by hand per photo, and a rating never means for sale. `folder` is still logged on `photo_drops`. Rollback = v5 source in git history of `photo-drop-intake/index.ts`.

## 2026-12-19 — Option D: set print prices, shipping at checkout
- DB migration `set_prices_shipping_at_checkout`: new `print_products.set_price_cents` (print price without shipping). `price_cents` (old all-in price) is unchanged and still used by the legacy path.
- `create-checkout-session` **v37 → v38** (deploy v40, `verify_jwt: false`): optional `body.pricing === "set"`. Lines use `set_price_cents`; shipping = Prodigi Standard shipping to `body.destination` (+ the tax Prodigi adds), rounded up to the dollar, as its own Stripe line "Standard shipping". One copy = the `prodigi_quotes` row (quote-sweep, hourly); more than one copy = one live Prodigi quote for the whole cart (6 s timeout, falls back to summed rows). Countries = every country where all SKUs in the cart have a priced quote (37 today). Real checkout needs a destination (400), unquoted country = 422. Metadata adds `pricing=set`, `ship_source`. Without `pricing` every line is v37. Snapshot `create-checkout-session.v38.ts`. Rollback: redeploy `create-checkout-session.v37.ts`.
- `create-digital-checkout` **v4 → v5** (`verify_jwt: false`): passes `pricing:"set"` through to the print quote, requires a destination in that mode, "Standard shipping" label, `metadata[pricing]=set`. Snapshots `create-digital-checkout.v4/` (rollback) and `create-digital-checkout.v5/`.
- Tested with quoteOnly (creates nothing): 8x12 paper US $31 + $15 shipping, GB $31 + $8; 2x 8x12 + framed 8x12 to US used the live cart quote ($45 shipping vs ~$59 summed); BR refused (422); legacy call unchanged ($45, free shipping).
- Front end (index.html `SET_PRICING`, `SET_PRICES`, `setShipFetch`; checkout.html country step; catalog-data.js prices; generator copy): see the PR. Client galleries (g.html) stay on the legacy all-in path.

## photo-drop-intake — v9 (2026-12-23, `verify_jwt` stays OFF; own token check)
The look-alike check compared new photos with the first 1,000 fingerprints only, and `photos.phash` held two
kinds that can't be compared (the admin page's and the intake's). Now the intake keeps its own in
`photos.drop_hash`, reads them a page at a time, and fills any that are missing first. A look-alike whose
capture time is known and different (a burst) goes up hidden as a possible duplicate instead of being skipped.
If the check can't run, the photo isn't added and the Mac retries. JSON `{ "fill_hashes": 150 }` only fills
missing values. New rows leave `phash` empty; the admin page's matching tool fills it with its own kind.

## quote-sweep — v3 (2026-12-23, `verify_jwt` stays OFF; own token check)
Adds a check on the shop's own prices: a US order must keep 50% of `set_price_cents` after Prodigi and Stripe
(`shop_below_floor` in `price_sweep_log`, same digest email, at most once per size every 30 days). The older 30% check reads `price_cents`, which
only client galleries sell at since 2026-12-19. v2 (paged reads, 2026-11-05) was live but never saved here.

## photo-web-swap — v1 (2026-12-25, `verify_jwt` OFF; own token check, same `photo-drop` token)
Replaces the web image of a photo already on the site, from the Mac, with no browser. Same result as "upload
preview" in /mr.manager: new `photo_assets` preview row, `photos.src` moved to it, old file and row kept for undo.
Never creates a photo or touches the print master. `generate-feeds.js` now refreshes `/feed-img/<id>.jpg` when
`src` changes (`feed-img-sources.json`); before, a swapped photo kept its old picture in the shop feeds.

## 2026-12-26: attempt limits, return links, visitor file lists
SQL: `attempt-limits-and-guards.v1.sql` (run before the functions; `redeem-code` v11 needs `claim_code_use`).
- `_limit.ts` (one copy per function): counts wrong codes per visitor in `public.rate_hits`, service role only. Right codes are given back. If the counter fails, the visitor is let through.
- `code-packs` **v1 → v2**, `redeem-code` **v10 → v11**, `download-preset` **v8 → v9**, `client-gallery` **v4 → v5**: attempt limits, 429 with a plain message. `redeem-code` counts uses in one database step.
- `create-checkout-session` **v38 → v39**, `create-digital-checkout` **v5 → v6**, `create-preset-checkout` **v5 → v6**: `_return.ts` keeps Stripe return links on our own sites; anything else becomes the live site. Prices, sizes and shipping unchanged (732 old/new comparisons). 🔴 A checkout tested on a Vercel preview now returns to the live site.
- `create-digital-checkout` v6 also limits wrong member codes: past the limit the code is ignored and the normal price applies.
- Database: visitors no longer list bucket files or read `photo_assets` rows of hidden photos (public image addresses still work; admin unchanged). `site_events` keeps 300 a minute and 50,000 a day from visitors, the rest is dropped quietly. `messages` takes 100 a day.
- Rollback: redeploy the previous snapshot of a function with verify_jwt:false. `redeem-code.v10.ts` and `create-preset-checkout.v5.ts` were copied from the live versions first.
- `redeem-code` **v11 → v12** (same day): every redeem on the presets storefront was failing ("Failed to look up code") because `code_packs` gave codes a second link to packs. v12 names the right one. v10 and v11 both have the fault.

## 2026-12-26: payouts v1, create-checkout-session v40, create-digital-checkout v7 (all `verify_jwt: false`)
Referral codes and model royalties, paid through Stripe Connect. Database half: `_sql/2026-12-26-payouts.sql`, applied first
(both checkouts read `payout_code()`, and an error there means no code, never a failed checkout). Ships switched off.
- **payouts v1** (`payouts.v1/`): public `open`, `check`, `signup`; `daily` needs the `payouts` token in `app_job_tokens`; the rest
  need `is_site_admin()` with the caller's own login. Only `pay()` sends money.
- **create-checkout-session v40**: v39 plus `_ref.ts`. An optional `ref` is saved as `print_orders.ref_person`, items keep `unit_cents`.
  What Stripe is asked to charge is the same as v39.
- **create-digital-checkout v7**: v6 plus the same.
- Test: `npx deno@2 run -A tools/payouts-test/run.ts`.
- Undo: untick "Payouts on" at /mr.manager/payouts. To go back further, redeploy v39 and v6; the new tables and columns can stay.

## 2026-12-26: payouts v2 (`verify_jwt: false`)
Shares come out of net instead of the price. Net = price after discounts, less the lab's cost to make the print (with its tax, from
`prodigi_quotes`), less that item's part of Stripe's real fee. Shipping isn't counted. Database half: `_sql/2026-12-26-payouts-net.sql`,
applied first. It replaces `payout_record()`, and v1 can't call the new one.
- Undo: rerun the `payout_record` part of `_sql/2026-12-26-payouts.sql` and redeploy v1.

## 2026-12-28: print check. print-check v1, stripe-webhook v34 (both `verify_jwt: false`)
A photo is only for sale while the file that prints shows the same picture. Database half: `_sql/2026-12-28-print-check.sql`, then
`_sql/2026-12-28-print-check-on.sql` in one go, before stripe-webhook v34 (it calls `print_order_check()`).
- **print-check v1** (`print-check.v1/`): compares two small copies in plain code when `photos.src` or a print file changes. Needs the
  `print-check` token in `app_job_tokens`. No repeating job. Never changes a photo or a print file.
- **stripe-webhook v34**: v33 plus one look before the lab. A pair that isn't cleared = order saved as `held`, email to Stuart, nothing sent.
  Once fixed, resend the event from Stripe.
- Test: `npx deno@2 run -A tools/print-check-test/run.ts`.
- Undo: redeploy v33, drop the four `trg_print_*` triggers, put the ids in `print_holds` back on sale.

## 2026-12-30: Printify (NOT DEPLOYED). create-checkout-session v41, stripe-webhook v35, printify-shipping v1 (all `verify_jwt: false`)
A second printer for posters and postcards. Live stays on v42 and v34 until Stuart says these can go on sale. 🔴 Deploy create-checkout-session **v43**, not v41: v41 refuses client gallery orders.
Order: `_sql/2026-12-30-printify.sql` (columns only), the three functions, then `_sql/2026-12-30-printify-on.sql` (prices and printer).
Last: set `PRINTIFY_ON = true` in both `index.html` and `catalog-data.js`, merge, then run the feed rebuild. Have that merge ready before running the SQL: in between, posters show the old price and charge the new one. While it is false the shop shows today's posters and no postcards.
- **create-checkout-session v41**: v40 plus items whose `print_products.printify` is filled in. Their shipping comes from that column.
  With the column empty it charges the same as v40. **v43** is v41 plus v42 below.
- **stripe-webhook v35**: v34 plus Printify. It splits an order by printer, saves each printer's order id at once, and never orders
  twice from the same one. No clear answer from the printer = order stays `paid` and Stuart gets an email.
  It is built on v34, so the print check has to be switched on first.
- **printify-shipping v1**: takes Printify's signed updates, reads the order back from Printify, and emails the buyer once per parcel.
- Secrets: `PRINTIFY_API_KEY`, `PRINTIFY_WEBHOOK_SECRET`, `OWNER_EMAIL`.
- Test: `npx deno@2 run -A tools/printify-test/run.ts`.
- Undo: `_sql/2026-12-30-printify-off.sql`, then redeploy v42 and v34.

## 2026-12-30: client galleries use shop prices. create-checkout-session v42, quote-sweep v4 (both `verify_jwt: false`)
Stuart's yes, Dec 30: same print prices as the shop, real shipping at checkout, and no more margin emails about the old setup.
- **create-checkout-session v42**: v40, but a gallery order may send `pricing: "set"` with a `destination`. Deploy it before the new
  `g.html`. A gallery page still open from before keeps paying the all-in price it shows.
- **quote-sweep v4**: emails only `shop_below_floor` (US shop sale keeps under 50%, once per size every 30 days). The 30% check on the
  old all-in price is gone. Fees still update and failed quotes are still logged, without mail. The hourly quotes that set shipping are unchanged.
- Test: `npx deno@2 run -A tools/gallery-prints-test/run.ts`.
- Undo: put the old `g.html` back, then redeploy v40. For the emails, redeploy `quote-sweep.v3.ts`.
