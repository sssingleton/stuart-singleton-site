# Client galleries

## Sub-features
- A client's private photos: choose, unlock what is included, buy more, download, order prints, ask for an edit.
- Admin at `/mr.manager/galleries`: make a gallery, upload, publish, extend, grant photos.

## How a visitor gets there
- Only by the full link from Stuart, `/g/<slug>?code=<code>`. Without the code it says "Link not recognized".
- Admin: the Galleries link in mr.manager, with the same sign-in.

## Drive it
```bash
# Choose and unlock one photo
node tools/verify-site/verify.mjs --route "/g/fixture?code=FIXTURE" --fixtures tools/verify-site/fixtures/client-gallery \
  --expect-text "FIXTURE SHOOT" --click '.tile[data-id="fx-2"] .pick' --expect-text "1 left after this" \
  --click "#d-go" --click "#s-go" --expect-write "client-gallery=>action:unlock=>code:FIXTURE=>photo_ids:[fx-2]"
# A link without its code stays shut
node tools/verify-site/verify.mjs --route /g/fixture --fixtures tools/verify-site/fixtures/client-gallery \
  --expect-text "LINK NOT RECOGNIZED"
# Admin sign-in
node tools/verify-site/verify.mjs --route /mr.manager/galleries --fill "#le=>checker@verify.test" --fill "#lp=>mock" \
  --click "#lf button" --expect-gone "#lf"
```

## What fools a tester
- Every `client-gallery` action gets the same fixture answer, so after an unlock the photo still looks locked. The proof is the `unlock` write, not the picture.
- Whether a wrong code is refused is decided by the edge function. This tool cannot prove privacy.
- Uploading files is not driven. Say so if you changed it.
- Never put a real client's name, code or photos in a fixture.
