# Referral codes, model royalties and payouts

## Sub-features
- A referral code at checkout, from a link (`/r/CODE`) or typed in the cart. It never changes the price.
- A cut for a signed person tagged in a photo that sells as a print. Every cut is a percent of net: price less lab cost and card fee.
- Stuart's page: rates, people, what's owed, sending money. The person's own page: Stripe sign-up.

## How a visitor gets there
- `/r/CODE` goes to `/shop?ref=CODE`. The code is kept for 30 days in that browser, and the newest one wins. `/checkout?...&ref=CODE` works too.
- In the cart: "Have a referral code?", shown only while payouts are on.
- Stuart: `/mr.manager/payouts`. A payee: `/get-paid#<their private key>`.

## Drive it
```bash
# A referral link reaches checkout
node tools/verify-site/verify.mjs --route "/shop?ref=fixture" --phone --fixtures tools/verify-site/fixtures/payouts \
  --click "#shop-grid .shop-card-buy" --click '.print-mat-btn[data-material="paper"]' --click '.print-size-btn[data-sku="GLOBAL-FAP-8X12"]' \
  --click "#print-addcart-btn" --expect-gone "#print-modal.open" --click "#cart-fab" --expect-text "FIXTURE" \
  --click "#cart-checkout-btn" --expect-write "create-checkout-session=>ref:FIXTURE"
# A code typed in the cart
node tools/verify-site/verify.mjs --route /shop --phone --fixtures tools/verify-site/fixtures/payouts \
  --click "#shop-grid .shop-card-buy" --click '.print-mat-btn[data-material="paper"]' --click '.print-size-btn[data-sku="GLOBAL-FAP-8X12"]' \
  --click "#print-addcart-btn" --expect-gone "#print-modal.open" --click "#cart-fab" --click "#cart-ref button" --fill "#cart-ref-input=>fixture" \
  --expect-tappable "#cart-modal" --click "#cart-ref form button" --expect-text "FIXTURE" --click "#cart-checkout-btn" --expect-write "create-checkout-session=>ref:FIXTURE"
# Stuart's page: check for sales, then pay takes two taps
node tools/verify-site/verify.mjs --route /mr.manager/payouts --phone --fixtures tools/verify-site/fixtures/payouts --fill "#le=>checker@verify.test" --fill "#lp=>mock" \
  --click "#lf button" --expect "#sf" --expect-tappable "#app" --click "#sync" --expect-text "1 new, 2 rechecked." \
  --click '[data-act="pay"]' --expect-text "Tap again to send \$40.12" --click '[data-act="pay"]' --expect-write "payouts=>action:pay"
# A payee's sign-up page
node tools/verify-site/verify.mjs --route "/get-paid#abc" --phone --fixtures tools/verify-site/fixtures/payouts --expect-tappable "#app" \
  --click "#go" --expect-write "payouts=>action:signup=>key:abc"
# The sums, holds, refunds, lost replies from Stripe and who may call what
npx --yes deno@2 run -A tools/payouts-test/run.ts
```

## What fools a tester
- The fixture says yes to every code. Unknown codes, who may call what and every sum are covered by the last command, which runs the real function files against a database in memory and a pretend Stripe.
- With payouts off the cart shows no code line at all, so a missing line on the live site is not a fault.
- The last command proves our half only. Stripe's real sign-up and transfers need a test key, or the first real person.
- `/r/CODE` is a redirect in `vercel.json`. Check it on a preview or live, not here.
