# Gallery

## Sub-features
- Photo wall with All photos / Print sets views, camera buttons, tag filter.
- Photo view: large photo, collections, similar photos, copy link, "Buy a print" or "Request a print".

## How a visitor gets there
- Home, then Photos. Direct link `/photos`. Shared photo `/photos?photo=<id>`. Shared stack `/photos?set=<slug>`.

## Drive it
```bash
# Open a photo from the wall
node tools/verify-site/verify.mjs --route /photos --click ".photo-item[data-pid]" --expect "#pd .pd-buy"
# Tag filter on a phone
node tools/verify-site/verify.mjs --route /photos --phone --click "#tag-toggle" --expect "#tag-groups"
# Shared photo link
node tools/verify-site/verify.mjs --route "/photos?photo=1899" --expect "#pd .pd-buy" --expect-url "/photos?photo=1899"
```

## What fools a tester
- The wall draws from `gallery.json` first, then the live `photos` table corrects it. Here the table answers empty, which the page treats as a failed load, so you only ever see the saved copy. To test the live path, add a `photos.json` fixture.
- A photo column the first draw needs must be in `gallery.json` too, or it works here with a fixture and is missing for a second on the live site.
- The Filter button exists only on phone widths. Desktop shows the tags already open.
- Pictures are grey placeholders. Real photo loading, thumbnails and sharpness are not proven here.
- Similar photos and smart search come from the database and answer empty.
