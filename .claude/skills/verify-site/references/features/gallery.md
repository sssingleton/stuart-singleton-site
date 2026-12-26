# Gallery

## Sub-features
- Photo wall with All photos / Print sets views, camera buttons, tag filter.
- Photo view: large photo, collections, similar photos, copy link, "Buy a print" or "Request a print".
- Photo web (`/photos/web`): drag in any direction over a glass background, tap a photo to rebuild the web around it, filter by place, subject or color.

## How a visitor gets there
- Home, then Photos. Direct link `/photos`. Shared photo `/photos?photo=<id>`. Shared stack `/photos?set=<slug>`.
- Photo web: the Web button beside All photos and Sets, or `/photos/web`, `/photos/web?photo=<id>`, `/photos/web?place=paris`.

## Drive it
```bash
# Open a photo from the wall
node tools/verify-site/verify.mjs --route /photos --click ".photo-item[data-pid]" --expect "#pd .pd-buy"
# Tag filter on a phone
node tools/verify-site/verify.mjs --route /photos --phone --click "#tag-toggle" --expect "#tag-groups"
# Shared photo link
node tools/verify-site/verify.mjs --route "/photos?photo=1899" --expect "#pd .pd-buy" --expect-url "/photos?photo=1899"
# From the wall to the photo web on a phone
node tools/verify-site/verify.mjs --route /photos --phone --expect-tappable "a.view-btn" --click "a.view-btn" --expect-url /photos/web --expect "#stage .t"
# A photo opened in the web leads on to its own page
node tools/verify-site/verify.mjs --route "/photos/web?photo=1899" --expect-text "Photo page" --click "#card .row a:last-of-type" --expect-url "/photos?photo=1899"
```

## What fools a tester
- The wall draws from `gallery.json` first, then `/api/gallery` (minutes old, shared by all visitors) corrects it. Here `/api/gallery` answers with `gallery.json` too. To test the correction, add an `api.gallery.json` or `photos.json` fixture. Visitors read the `photos` table only when a link needs a photo neither copy has.
- A photo column the first draw needs must be in `gallery.json` too, or it works here with a fixture and is missing for a second on the live site.
- The Filter button exists only on phone widths. Desktop shows the tags already open.
- Pictures are grey placeholders. Real photo loading, thumbnails and sharpness are not proven here.
- Similar photos and smart search come from the database and answer empty.
- The photo web reads `gallery.json` and `labs/photo-web/web.json`, never the database. A photo missing from `web.json` is missing from the web only: `generate-photo-web.js` adds it once it has smart tags.
- Its glass takes color from the real pictures, so with placeholders it looks grey. Check the look on the Vercel preview.
