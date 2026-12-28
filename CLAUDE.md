# stuartsingleton.com — notes for Claude sessions

## Testing the live site without polluting analytics
Before any headless / Playwright / automated visit to https://stuartsingleton.com, load
`https://stuartsingleton.com/api/notrack` in that browser context first (sets the
`ss_notrack` cookie; `/api/track` then drops every event from it). Or start at
`/api/notrack?to=/shop` to land on a page. The Meta pixel still fires, so pixel checks work.
If the test is checking `/api/track` itself, skip this and say so in the vault note.

Do not set `localStorage.ss_admin=1` for tests unless you also want the Meta pixel off
(index.html skips both when it is set).

## Git
`main` lives in this worktree (`stuart-singleton-site-main`). `stuart-singleton-site` is on
`sets-preview`. Commit only the files you meant to change; check `git status` first.

## Conversations
This repo is public, so never commit a Conversations post Stuart hasn't approved, not even on a
branch. Unapproved and unreleased text goes in the `html` column of `public.conversations`
(Supabase), which also decides what is open. A post needs a row there or its page is a 404.
When a post opens, add its slug to `ALWAYS_OPEN` in middleware.js and to generate-sitemap.js.
/conversations/drafts (conversations-admin.html) is Stuart's sign-in page for reading drafts and
seeing stats. The file is public, so draft text only ever comes from `conversation_draft()`.
New post pages need `<script src="/conversations/visits.js" defer></script>` before `</body>`.

## File names carry rules, CI checks them
`node tools/check-file-rules.mjs` runs on every pull request; run it before pushing. It covers frozen
`.v<N>` snapshots, generated files, one source per edge function, and Conversations numbers (01, 02, 03, no gaps), and each error says how to fix it.

## Generated files are rebuilt by CI
`.github/workflows/rebuild-shop-feeds.yml` rebuilds the shop feeds, print and collection pages, catalogs,
gallery.json, music/prints.js, sitemap.xml and robots.txt every 6 hours (and on demand from the Actions tab) and commits to
`main` when photos changed. So `git pull` before working on main.
gallery.json is the saved copy the gallery and shop draw from before the live database answers
(`applySavedGallery` in index.html). A photo column the first draw needs must be added there too.
The page then corrects itself from `/api/gallery`, a live copy Vercel shares between all visitors
(1 to 5 minutes old). Don't add a full read of `photos`, `photo_assets` or `gallery_photo_order` to
a visitor page: a few at once stalled the database on Dec 25 and 26, 2026. Both copies are built by
`api/_lib/gallery.mjs`. /mr.manager still reads the tables directly.
