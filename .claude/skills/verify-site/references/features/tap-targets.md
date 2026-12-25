# Tap targets on phones

## Sub-features
- Every button, menu, field and stand-alone link is at least 40 px tall to a finger. Desktop keeps its smaller sizes.
- Main buttons really are that tall. Small text links look the same and have an invisible area around them (`::after`).

## How a visitor gets there
- Any page on a phone or tablet. The rules sit in the `TAP TARGETS` block at the end of each page's styles, inside `@media (hover: none), (pointer: coarse)`.

## Drive it
```bash
# Home, contact form and music
node tools/verify-site/verify.mjs --route / --phone --expect-tappable body --click 'button[onclick="openContact()"]' --expect-tappable "#contact-modal"
node tools/verify-site/verify.mjs --route / --phone --click 'button.choice-btn[onclick*="music"]' --expect-tappable "#music-page"
# Gallery with its filters open, and the photo view
node tools/verify-site/verify.mjs --route /photos --phone --click "#tag-toggle" --expect-tappable "#photos-page"
node tools/verify-site/verify.mjs --route "/photos?photo=1899" --phone --fixtures tools/verify-site/fixtures/shop --expect-tappable "#pd"
# Shop with a filter on and the print sets open
node tools/verify-site/verify.mjs --route /shop --phone --fixtures tools/verify-site/fixtures/shop \
  --click ".sf-pill" --click ".shop-sets-wrap > summary" --expect-tappable "#photos-page"
# Buy window, then the cart
node tools/verify-site/verify.mjs --route "/p?id=1899" --phone --fixtures tools/verify-site/fixtures/shop \
  --click '.print-mat-btn[data-material="paper"]' --click '.print-size-btn[data-sku="GLOBAL-FAP-8X12"]' --expect-tappable "#print-modal" \
  --click "#print-addcart-btn" --expect-gone "#print-modal.open" --click "#cart-fab" --expect-tappable "#cart-modal"
# Cart on a phone held sideways, where the item list once shrank to nothing
node tools/verify-site/verify.mjs --route "/p?id=1899" --sideways --fixtures tools/verify-site/fixtures/shop \
  --click '.print-mat-btn[data-material="paper"]' --click '.print-size-btn[data-sku="GLOBAL-FAP-8X12"]' \
  --click "#print-addcart-btn" --expect-gone "#print-modal.open" --click "#cart-fab" --expect-tappable "#cart-modal"
# Set picker, profiles, a pack and the Meta checkout page
node tools/verify-site/verify.mjs --route /sets/downtown-relfections --phone --fixtures tools/verify-site/fixtures/shop --expect-tappable "#set-modal"
node tools/verify-site/verify.mjs --route /shop/profiles --phone --fixtures tools/verify-site/fixtures/shop --expect-tappable "#photos-page"
node tools/verify-site/verify.mjs --route /shop/presets/fixture-free --phone --fixtures tools/verify-site/fixtures/shop --expect-tappable "#dg-modal"
node tools/verify-site/verify.mjs --route "/checkout?products=1899-fap-8x12:1" --phone --fixtures tools/verify-site/fixtures/shop --expect-tappable body
# Booking form, client gallery, gear, contact and the Conversations hub
node tools/verify-site/verify.mjs --route /book --phone --click "#svc-band" --click "#bk-expand" --expect-tappable "#photos-page"
node tools/verify-site/verify.mjs --route "/g/fixture?code=FIXTURE" --phone --fixtures tools/verify-site/fixtures/client-gallery --expect-tappable body
node tools/verify-site/verify.mjs --route /gear --phone --expect-tappable body
node tools/verify-site/verify.mjs --route /contact --phone --expect-tappable body
node tools/verify-site/verify.mjs --route /conversations --phone --expect-tappable body
```

## What fools a tester
- `covered` in a failure means something else sits on the control's middle. An open window covers the page behind it, so point the check at the window, not `body`.
- Only height is measured, not width. It checks six of each kind of control, so a single odd card further down can slip through.
- Without `--phone` the touch rules are off and nearly everything fails. That is the desktop size, not a bug.
- Not covered: footer links on articles, guides and `/print/<slug>` pages, the lab games, and the admin.
