---
name: verify-site
description: Drive a local copy of stuartsingleton.com, including the /mr.manager admin, with Supabase answered from fixtures, and capture screenshots plus every write the page tried to send. Use to prove a site or admin change before merging, and as the checker step for verified auto-merges.
---

# Verify the site (local copy, saved data)

Stuart's rule (Dec 17 2026): a PR on his repos merges without his tap once CI is green and a fresh checker (not the agent that wrote it) proved it on the real app. For mr.manager he chose **local copy, saved data**: never sign in to the live admin, never create a test admin on the live site (mr.manager has one access level, full admin).

What this proves: the page loads with no JS errors, the change renders, buttons send the right writes (table and body). What it does not prove: database permissions, RLS or SQL in migrations. Say that in the PR when the change touches them.

## Launch
`node tools/verify-site/verify.mjs [--route /mr.manager] [--tab <data-tab>] [--fixtures <dir>] [--click "<css>"]... [--out <dir>]`

It serves the repo on localhost with the exact-path rewrites from `vercel.json`, starts Chromium (Playwright), and answers the outside world itself:
- Supabase (`zbcdeglxwrappriwpxwt.supabase.co`): sign-in returns a mock session, `rpc/is_site_admin` returns true, any other table or RPC returns `<fixtures>/<table>.json` or `<fixtures>/rpc.<name>.json`, else `[]`. Storage signing returns a placeholder URL. Writes are recorded, never sent.
- Pictures from Supabase or stuartsingleton.com: grey placeholders labelled with the file name.
- supabase-js and p5 come from npm (cached in `tools/verify-site/.cache/`, gitignored). Other third parties get an empty answer.
Ready = the admin panel is visible after the mock sign-in. First run needs registry.npmjs.org once.

## Doctor
`node tools/verify-site/verify.mjs --route / --out /tmp/vs-doctor` must end `ran ... 0 console errors`. If supabase-js fails to load, delete `.cache/` and rerun.

## Drive
- Tabs: `--tab photos|review|analytics` (`.admin-tab[data-tab=...]`).
- Clicks: repeat `--click "<css>"`; each click gets a screenshot. Prefer ids and data attributes in index.html (`#mr-row-<id> .mr-actions button:nth-child(2)`).
- Data: copy `fixtures/master-review/` as a pattern. Put a few rows shaped exactly like the real RPC or table (column names from the SQL in `_sql/` or the code that reads them), named so they read as fixtures.

## Evidence
`<out>/report.json`: `harnessErrors`, `consoleErrors`, `failedLocalRequests`, `supabaseWrites`, `screenshots`. Exit 1 on any console or harness error. A pass needs: the screenshot of the changed view, and for buttons the matching entry in `supabaseWrites`. Attach the screenshots to the PR or the inbox card. Before trusting a new check, break the change on purpose and watch it go red.

## Cleanup
The harness closes its own browser and server. Output goes to `$TMPDIR/verify-site-<time>` unless `--out` is given; keep it until the PR merges, then delete it. Never write fixtures with real customer data (names, emails, addresses, orders).

## Helpers
`tools/verify-site/verify.mjs` (Node 18+, needs the `playwright` package and Chromium). Fixtures in `tools/verify-site/fixtures/`.
