# Presets, profiles and downloads

## Sub-features
- Halation Profiles: $5 each, 5 for $20, 10 for $35, all 15 for $45. Preset packs with their own price. Member price with a Sunbalance Pack code.
- Free pack by email. Downloads page by order code.

## How a visitor gets there
- Shop tabs. `/shop/profiles`, `/shop/presets`, and a direct link to one pack: `/shop/presets/<slug>`.
- After paying: `/shop/downloads?session_id=...`. From the order email: `/shop/downloads?code=<code>`.

## Drive it
```bash
# Add a profile and check out
node tools/verify-site/verify.mjs --route /shop/profiles --fixtures tools/verify-site/fixtures/shop \
  --expect-text "Halation Profiles" --click ".dg-add" --click "#cart-fab" --expect ".cart-dline" \
  --click "#cart-checkout-btn" --expect-write "create-digital-checkout=>packIds:[00000000-0000-4000-8000-000000000101]=>successUrl:http"
# Free pack from its direct link
node tools/verify-site/verify.mjs --route /shop/presets/fixture-free --fixtures tools/verify-site/fixtures/shop \
  --expect "#dg-modal.open" --fill "#dg-free-email=>checker@verify.test" --click "#dg-modal form button[type=submit]" \
  --expect-text "Check your inbox" --expect-write "free-pack-signup=>checker@verify.test"
# Downloads by code
node tools/verify-site/verify.mjs --route "/shop/downloads?code=SP-FIXTUR" --fixtures tools/verify-site/fixtures/shop \
  --expect-text "fixture-presets.zip" --expect-write "code-packs=>SP-FIXTUR"
```

## What fools a tester
- With no `packs` fixture the shop has no profiles, hides that tab, and quietly sends `/shop/profiles` to `/shop/presets`. That is correct behaviour with empty data, not a broken route.
- Prints and downloads share one cart. With any download in it, checkout goes to `create-digital-checkout`, prints included. Test a mixed cart when you touch either.
- "All 15" pricing counts to 15. The fixture has two profiles.
- Not reachable here: the real file, the email, and the paid return (`session_id`), which needs a `fn.preset-order-status.json` fixture.
