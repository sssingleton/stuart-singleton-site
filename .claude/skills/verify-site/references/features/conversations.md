# Conversations

## Sub-features
- Published posts, the hub page, the glossary. Posts that open on a date. Stuart's drafts and stats page.

## How a visitor gets there
- `/conversations`, then a post. Direct link `/conversations/<slug>`. Email links for confirm and unsubscribe.
- Drafts: `/conversations/drafts`, or the Conversations tab in mr.manager, with the admin sign-in.

## Drive it
```bash
# An open post
node tools/verify-site/verify.mjs --route /conversations/cover-songs --expect "h1"
# Read a draft
node tools/verify-site/verify.mjs --route /conversations/drafts --fixtures tools/verify-site/fixtures/conversations-admin \
  --fill "#le=>checker@verify.test" --fill "#lp=>mock" --click "#lf button" --expect-text "Fixture draft post" \
  --click 'a[href="#read=fixture-draft"]' --expect ".stage iframe"
```

## What fools a tester
- `middleware.js` and `/api/conversations` do not run here. Every post file in the repo opens, locked or not, so a page loading here says nothing about whether it is public. Check locks on the Vercel preview: an unopened slug must not show its text.
- The hub is built by `/api/conversations` on the live site. Here you see the plain file.
- A post needs a row in `public.conversations` or its page is a 404 on the live site, even though it opens here.
- This repo is public. Never commit draft text, not even in a fixture.
