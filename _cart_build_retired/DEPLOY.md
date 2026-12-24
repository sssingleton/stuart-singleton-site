# Multi-photo cart: RETIRED, do not deploy from this folder

This is the plan the cart was first built from, kept for history. The cart has been live for a long time, and
the checkout and webhook files here (v24 and v23) are far behind it. Deploying them would undo later
pricing, shipping, gallery and double-order fixes.

To change checkout or the webhook:
1. Read `_edge_fn_snapshots/VERSIONS.md` for the live version of `create-checkout-session` and `stripe-webhook`.
2. Pull the live source from Supabase (`get_edge_function`). It is the source of truth.
3. Deploy with `verify_jwt: false`, save the result as a new `_edge_fn_snapshots/<function>.v<N>.ts`, and log it in VERSIONS.md.

Everything below is the original runbook, as written before the first deploy. Don't follow it.

## What changed
- **Frontend** (`index.html`): added an "Add to Cart" button in the buy modal, a
  floating cart button, a cart drawer, and `checkoutCart()`. The old
  `submitPrintOrder()` ("Buy It Now") is untouched. Cart persists in
  `localStorage` (`sss_cart_v1`) and is cleared on the success page.
- **Edge fn `create-checkout-session` v24** (`create-checkout-session.v24.retired.ts`):
  now accepts `{ items:[...] }` OR the legacy `{ photoId, sku, ... }`. Same
  price map, same variant whitelist, same server-side size/ratio gate — applied
  per item. Writes the full list to `print_orders.items`.
- **Edge fn `stripe-webhook` v23** (`stripe-webhook.v23.retired.ts`): fulfils every
  item in `print_orders.items` as one Prodigi order with multiple lines. Falls
  back to the single item in Stripe metadata for legacy orders.
- **DB** (`migration.sql`): adds a nullable `items jsonb` column to `print_orders`.

## Original deploy order (history, do not run)
1. **Run the migration** — additive, safe on live:
   `print_orders` gets a nullable `items jsonb` column.
2. **Deploy `create-checkout-session` v24** (was `create-checkout-session.v24.retired.ts`).
   Single-item "Buy It Now" still works; it just also writes `items`.
3. **Deploy `stripe-webhook` v23** (was `stripe-webhook.v23.retired.ts`).
   Reads `items` when present, else metadata (legacy).
4. **Push the site** (`index.html`) so the cart UI goes live.

If you push the site *before* step 2, "Buy It Now" still works but the cart's
Checkout button will error until v24 is live — so keep this order.

## Test before going fully live (Stripe TEST mode)
1. Temporarily point `STRIPE_SECRET_KEY` at your **test** key (or test in a
   Supabase branch). Use Stripe's `4242 4242 4242 4242` test card.
2. Add **2–3 different photos/sizes** to the cart → Checkout. Confirm:
   - Stripe shows all line items with correct prices + a $0 "Free shipping" rate.
   - `print_orders` row has `items` populated and `amount_total` = sum.
   - Webhook (test-mode Prodigi sandbox key) creates ONE Prodigi order with
     multiple items; owner email lists every line + which asset printed.
3. Add a **framed** item → confirm Canada is removed from the shipping countries.
4. Try a size the photo can't support → confirm it's blocked (422) — the gate
   runs per item, so a bad item blocks the whole cart with a clear message.
5. Cancel a checkout → confirm the cart is still intact (only the success page
   clears it).

Prices are unchanged from v23. Rollback = redeploy the previous function
versions; the `items` column can stay (harmless).
