---
name: verify-site
description: Drive a local copy of stuartsingleton.com, including the /mr.manager admin, with Supabase answered from fixtures, and capture screenshots plus every write the page tried to send. Use to prove a site or admin change before merging, and as the checker step for verified auto-merges.
---

# Verify the site (local copy, saved data)

Stuart's rule (Dec 17 2026): a PR on his repos merges without his tap once CI is green and a fresh checker (not the agent that wrote it) proved it on the real app. For mr.manager he chose **local copy, saved data**: never sign in to the live admin, never create a test admin on the live site (mr.manager has one access level, full admin).

What this proves: the page loads with no JS errors, the change renders, buttons send the right writes (table and body). What it does not prove: database permissions, RLS or SQL in migrations, edge functions, `api/` functions or `middleware.js`. Say that in the PR when the change touches them.

## The order of a check
1. Run the doctor.
2. Read the diff, then the page for each feature it touches in [references/features/](references/features/README.md): how visitors reach it, how to drive it, what fools a tester.
3. Drive it, including the ways in the author didn't mention. For any change to `index.html`, also drive `journeys`.
4. Find the one fact that makes the change safe, and prove it (below).
5. Report.

## Launch
`node tools/verify-site/verify.mjs [--route /mr.manager] [--tab <data-tab>] [--phone | --sideways] [--slow] [--stuck-db] [--fixtures <dir>] [--out <dir>] [steps...]`

Steps run in order, one screenshot each: `--click`, `--fill "<css>=><value>"`, `--select "<css>=><value>"`, `--scroll`, `--go back|forward|reload`, `--expect "<css>"`, `--expect-text`, `--expect-gone`, `--expect-tappable "<css>"` (40 px or more to tap, use with `--phone`), `--expect-url`, `--expect-write "<table, function or host>=><text>=><text>..."` (every text in the same write). The top of `verify.mjs` explains each. A failed step exits 1, and a mistyped option or impossible setup exits 2. A misspelled `--expect-gone` always passes, so `--expect` the same thing first.

`node tools/verify-site/check-map.mjs [page...]` runs every command in the feature map. A green map means the main paths still work. It is not proof of amounts, order contents or wording your change touches: match those in the write's body yourself.

It serves the repo on localhost with the redirects and rewrites from `vercel.json` (rules for bots are skipped), starts Chromium (Playwright), and answers the outside world itself:
- Supabase (`zbcdeglxwrappriwpxwt.supabase.co`): sign-in returns a mock session, `rpc/is_site_admin` returns true, any other table or RPC returns `<fixtures>/<table>.json` or `<fixtures>/rpc.<name>.json`, else `[]`. Storage signing returns a placeholder URL. Writes are recorded, never sent.
- Pictures from Supabase or stuartsingleton.com: grey placeholders labelled with the file name.
- supabase-js and p5 come from npm (cached in `tools/verify-site/.cache/`, gitignored). Other third parties get an empty answer; posts to them are kept in `outsidePosts`.
- `/api/*`: `api.<name>.json` from the fixtures, else `{}`. Analytics events are kept in `trackEvents`.
Ready = the admin panel is visible after the mock sign-in. First run needs registry.npmjs.org once.

## Doctor
`node tools/verify-site/verify.mjs --route / --out /tmp/vs-doctor` must end `ran ... 0 console errors`. If supabase-js fails to load, delete `.cache/` and rerun.

## Drive
- Tabs: `--tab photos|review|analytics` (`.admin-tab[data-tab=...]`).
- Start from the feature's page in the map; its commands work as they are.
- Clicks: repeat `--click "<css>"`; each click gets a screenshot. Prefer ids and data attributes in index.html (`#mr-row-<id> .mr-actions button:nth-child(2)`).
- Data: copy `fixtures/master-review/` as a pattern. Put a few rows shaped exactly like the real RPC or table (column names from the SQL in `_sql/` or the code that reads them), named so they read as fixtures.

## Evidence
`<out>/report.json`: `harnessErrors`, `consoleErrors`, `failedLocalRequests`, `supabaseWrites`, `rpcCalls` (database functions, which can write too), `outsidePosts`, `apiCalls`, `trackEvents`, `localStorage`, `finalUrl`, `screenshots`. Exit 1 on any console or harness error. A pass needs: the screenshot of the changed view, and for buttons the matching entry in `supabaseWrites`. Attach the screenshots to the PR or the inbox card. Before trusting a new check, break the change on purpose and watch it go red.

## The one fact that makes it safe
Most changes are safe because of one fact: "nothing else writes this address", "every caller already passes a country", "the column is never null". Find it, write it in one sentence, and prove it. An unproven fact is the usual way a tidy diff breaks a page nobody opened.

Look where a text search stops: a value read from JSON or a database column, a name built at run time, a timer racing a fetch, an edge function with its own copy of the rule, a page three steps later that reads what this one saved.

How strong is the proof? Say the level you reached:
1. Someone said so.
2. You pointed at the line.
3. You showed the bad case can't happen, for example by listing every caller.
4. You ran it: a script that calls the real code and fails loudly when the fact is false.
5. You reproduced it in the running page: red with the fact broken, green with it true.

Reach 4 or 5 before an automatic merge. Below that, the change can still merge only if nothing a visitor pays, books or signs depends on it, and the report says "unproven". If the fact lives where this tool can't go (a database rule, an edge function, `middleware.js`, a price kept in three places), prove it there, on the Vercel preview or with a read-only query. If you can't, stop and say what is missing.

Report, in this order:
- **What it does**, one or two sentences.
- **The one fact**: the sentence, its level, and the command or output that proves it.
- **Risks left**: file and line, how likely, what it would cost, how to check.
- **Cleared**: what looked risky and isn't, and why.
- **Driven and skipped**: which ways in, with screenshots, and the reason for each skip.
- **Verdict**: merge, or don't.

Example, from the change that added this section. A shared set link lost its address on slow phones. The first guess, one late timer, was a level 2 fact: it pointed at a plausible line and the fix did nothing. Running the page at a quarter speed and logging every address change showed two writers. The fact became "nothing resets the address while a set page is open", proven at level 5: `/shop` before the fix, `/sets/pink-echoes` after.

(Adapted from the blast-radius skill in Lauren Tan's pstack, MIT, github.com/cursor/plugins.)

## Cleanup
The harness closes its own browser and server. Output goes to `$TMPDIR/verify-site-<time>` unless `--out` is given; keep it until the PR merges, then delete it. Never write fixtures with real customer data (names, emails, addresses, orders).

## Helpers
`tools/verify-site/verify.mjs` (Node 18+, needs the `playwright` package and Chromium). Fixtures in `tools/verify-site/fixtures/`.
