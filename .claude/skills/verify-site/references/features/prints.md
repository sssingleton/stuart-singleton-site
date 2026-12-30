# Prints, cart and checkout

## Sub-features
- Shop grid with subject, place and color filters.
- Buy window: product, type (canvas only), size, frame, border, copies, Buy It Now, Add to Cart. It asks for no country: Buy It Now ships to where the visitor is.
- Cart: ship-to country menu, live shipping quote, quantities, bulk discount on paper prints, checkout handed to Stripe.

## How a visitor gets there
- Home, then Shop. `/shop`. "Buy a print" in the photo view.
- Product page `/print/<slug>`, from search, Pinterest and shopping ads.
- Direct buy links `/p?id=<id>` and `/shop?buy=<id>`. Open cart `/shop?cart=1`.
- `/checkout?products=<id>-<size>:<qty>`, from Meta shops. It skips the cart.

## Drive it
```bash
# Shop to cart to Stripe
node tools/verify-site/verify.mjs --route /shop --fixtures tools/verify-site/fixtures/shop \
  --click "#shop-grid .shop-card-buy" --click '.print-mat-btn[data-material="paper"]' \
  --click '.print-size-btn[data-sku="GLOBAL-FAP-8X12"]' --expect-text "shipping added at checkout" \
  --click "#print-addcart-btn" --expect-gone "#print-modal.open" --click "#cart-fab" --expect ".cart-line" \
  --click "#cart-checkout-btn" --expect-write "create-checkout-session=>sku:GLOBAL-FAP-8X12=>copies:1}=>pricing:set=>successUrl:http"
# Shipping to another country, from the cart's menu
node tools/verify-site/verify.mjs --route /shop --phone --fixtures tools/verify-site/fixtures/shop \
  --click "#shop-grid .shop-card-buy" --click "#print-addcart-btn" --expect-gone "#print-modal.open" --click "#cart-fab" --expect-text "$7 shipping" \
  --click "#cart-ship-status .ship-menu-btn" --click '#cart-ship-status li[data-value="GB"]' --expect-text "shipping to United Kingdom" \
  --expect-tappable "#cart-modal" --expect-write "create-checkout-session=>destination:GB"
# Filters
node tools/verify-site/verify.mjs --route /shop --click ".sf-pill" --expect ".sf-clear"
# Buy window on a phone
node tools/verify-site/verify.mjs --route /shop --phone --fixtures tools/verify-site/fixtures/shop \
  --click "#shop-grid .shop-card-buy" --expect "#print-size-grid .print-size-btn"
# Meta checkout link
node tools/verify-site/verify.mjs --route "/checkout?products=1899-fap-8x12:1" --fixtures tools/verify-site/fixtures/shop \
  --expect-text "1 print ready." --click "#go" --expect-write "create-checkout-session=>items:[{photoId:1899,sku:GLOBAL-FAP-8X12,frameColor:null,variant:print-master,copies:1}],pricing:set=>/shop,destination:US"
# Direct buy link
node tools/verify-site/verify.mjs --route "/p?id=1899" --fixtures tools/verify-site/fixtures/shop --expect "#print-modal.open" \
  --click '.print-mat-btn[data-material="paper"]' --click '.print-size-btn[data-sku="GLOBAL-FAP-8X12"]' --click "#print-addcart-btn" \
  --expect-gone "#print-modal.open" --click "#cart-fab" --click "#cart-checkout-btn" \
  --expect-write "create-checkout-session=>items:[{photoId:1899,sku:GLOBAL-FAP-8X12,frameColor:null,variant:print-master,copies:1}],pricing:set=>successUrl:http"
# Direct buy links while the database is stalled: they open from the saved copy, gallery.json
node tools/verify-site/verify.mjs --route "/p?id=1899" --phone --stuck-db --fixtures tools/verify-site/fixtures/shop \
  --click '.print-mat-btn[data-material="paper"]' --click '.print-size-btn[data-sku="GLOBAL-FAP-8X12"]' --click "#print-addcart-btn" --expect-gone "#print-modal.open" --click "#cart-fab" --expect ".cart-line"
node tools/verify-site/verify.mjs --route "/shop?buy=1899" --phone --stuck-db --fixtures tools/verify-site/fixtures/shop --expect "#print-size-grid .print-size-btn"
```

## What fools a tester
- Prices live in three places: `SET_PRICES` in `index.html`, the `print_products` table, and the `create-checkout-session` edge function, which charges the card. This tool proves only the first. A price or discount change needs the other two compared by hand.
- The fixture quote is always $31 + $7 = $38. A total that ignores the size or quantity you picked is the fixture, not a bug. Check the write's body instead.
- Shipping quotes and real checkouts both call `create-checkout-session`. Quotes carry `quoteOnly: true`; from the shop, only a real checkout has a `successUrl` starting with `http`. On `/checkout` both do, so the Meta command matches the real checkout's ending, `/shop,destination:US`.
- Posters and postcards made by Printify, with the money and the order behind them: `npx deno@2 run -A tools/printify-test/run.ts`.
- With `--stuck-db` the shipping amount never appears: it needs the database, here and on the live site. Picking a size and adding to the cart still work.
- The checkout click stays on the page here, because Stripe is never contacted.
- Added to Cart closes the buy window after about a second. Expect it gone before clicking the cart.
- `.shop-card-buy` is also the button on print sets, which sit first in the page and closed. Use `#shop-grid .shop-card-buy`.
- Photo 1899 must stay for sale. If it is unlisted, pick another id from `gallery.json`.
- Not reachable here: Stripe's page, the Prodigi order, the order email, Pinterest's `/p` redirect.
