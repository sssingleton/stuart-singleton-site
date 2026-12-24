# Journeys

Paths that cross features. Run these for any change to `index.html`, since the shop, gallery and booking share one page.

## Sub-features
- Gallery to purchase. Paper prints and downloads in one cart. Switching between shop and booking.

## How a visitor gets there
- From a shared link, mostly on a phone. Most people never see the home page.

## Drive it
```bash
# From a photo to the cart on a phone
node tools/verify-site/verify.mjs --route "/photos?photo=1899" --phone --fixtures tools/verify-site/fixtures/shop \
  --click "#pd .pd-buy" --click '.print-mat-btn[data-material="paper"]' --click '.print-size-btn[data-sku="GLOBAL-FAP-8X12"]' \
  --click "#print-addcart-btn" --expect-gone "#print-modal.open" --expect "#cart-fab.show"
# A print and a profile in one cart
node tools/verify-site/verify.mjs --route /shop --fixtures tools/verify-site/fixtures/shop \
  --click "#shop-grid .shop-card-buy" --click '.print-mat-btn[data-material="paper"]' --click '.print-size-btn[data-sku="GLOBAL-FAP-8X12"]' \
  --click "#print-addcart-btn" --expect-gone "#print-modal.open" --click '.shop-tab[data-tab="profiles"]' --click ".dg-add" \
  --click "#cart-fab" --expect ".cart-dline" --click "#cart-checkout-btn" --expect-write "create-digital-checkout=>packIds:[00000000-0000-4000-8000-000000000101]=>sku:GLOBAL-FAP-8X12=>copies:1}=>successUrl:http"
# Shop to booking and the address follows
node tools/verify-site/verify.mjs --route /shop --slow --click "#pm-book" --expect "#svc-call" --expect-url /book
```

## What fools a tester
- One address can be written by several parts of the page. Check where you end up with `--expect-url`, and use `--slow`.
- The cart survives in the browser. Each run here starts with an empty one, so a problem with an old saved cart will not show.
