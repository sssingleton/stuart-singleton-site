# Print sets

## Sub-features
- Sets list at the top of the shop, closed by default.
- Set page: tick 3 or more photos, choose one paper size, add them all with 15, 20 or 25 percent off.

## How a visitor gets there
- Shop, open "Print sets", choose one. `/sets` opens the shop with the list open.
- Shared link `/sets/<slug>`. A set stack in the gallery, then its shop button.

## Drive it
```bash
# Pick three photos, add them and check out
node tools/verify-site/verify.mjs --route /sets/downtown-relfections --fixtures tools/verify-site/fixtures/shop \
  --expect "#set-modal.open" --click "#set-grid .set-tile:nth-child(1)" --click "#set-grid .set-tile:nth-child(2)" \
  --click "#set-grid .set-tile:nth-child(3)" --click '#set-sizes [data-sku="GLOBAL-FAP-8X12"]' \
  --click "#set-add-btn" --expect "#cart-modal.open" --expect-text "3 paper prints · 15% off" --expect-text '−$13.95' \
  --click "#cart-checkout-btn" --expect-write "create-checkout-session=>items:[{photoId:663,sku:GLOBAL-FAP-8X12,frameColor:null,variant:print-master,copies:1},{photoId:664,sku:GLOBAL-FAP-8X12,frameColor:null,variant:print-master,copies:1},{photoId:665,sku:GLOBAL-FAP-8X12,frameColor:null,variant:print-master,copies:1}],pricing:set=>successUrl:http"
# A shared set link keeps its address on a slow phone
node tools/verify-site/verify.mjs --route /sets/pink-echoes --phone --slow --expect "#set-modal.open" --expect-url /sets/pink-echoes
# Closing the set page returns to the shop
node tools/verify-site/verify.mjs --route /sets/pink-echoes --expect "#set-modal.open" --click "#set-modal .set-back" \
  --expect-gone "#set-modal.open" --expect-url /shop
# Back leaves the set, Forward returns to it
node tools/verify-site/verify.mjs --route /sets --click ".shop-set" --expect "#set-modal.open" --go back \
  --expect-gone "#set-modal.open" --go forward --expect "#set-modal.open"
# The list opens from /sets
node tools/verify-site/verify.mjs --route /sets --expect ".shop-sets-wrap[open] .shop-set"
```

## What fools a tester
- An empty `print_sets` answer means "no sets are active" and hides every set. Without a fixture the tool answers with the public sets saved in `gallery.json`.
- Late data can undo what the page just did. On a slow load the preset list and a page timer used to reset an open set's address to `/shop`; a fast machine never showed it. Use `--slow` on anything that touches the address.
- −$13.95 is 15 percent of three 8×12 paper prints at $31. If you change that price on purpose, change it here.
- Framed sets and sets with fewer than 3 photos for sale never show.
- Slugs keep their original spelling, so `downtown-relfections` is right.
