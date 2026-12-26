# Feature map

What the site does, how a visitor reaches each part, how to drive it, and what fools a tester. Read the page for the feature you changed, plus `journeys.md`. The shape of this map follows the feature maps in Lauren Tan's verification skills (github.com/poteto, MIT).

| Page | Covers | Files that usually change it |
|---|---|---|
| [gallery](gallery.md) | `/photos`, filters, photo view, `/photos/web` | `index.html`, `gallery.json`, `generate-gallery.js`, `labs/photo-web/`, `generate-photo-web.js` |
| [prints](prints.md) | `/shop`, buy window, cart, `/checkout`, `/print/<slug>`, `/p` | `index.html`, `checkout.html`, `generate-print-pages.js` |
| [print-sets](print-sets.md) | `/sets`, `/sets/<slug>`, set picker | `index.html`, `print_sets` table |
| [digital](digital.md) | profiles, presets, free pack, downloads | `index.html`, `packs` table |
| [booking](booking.md) | `/book`, contact form | `index.html` |
| [client-gallery](client-gallery.md) | `/g/<slug>`, `/mr.manager/galleries` | `g.html`, `gallery-admin.html` |
| [admin](admin.md) | `/mr.manager` tabs, `/mr.manager/catalog` | `index.html`, `catalog-admin.html` |
| [payouts](payouts.md) | `/r/CODE`, code line in the cart, `/mr.manager/payouts`, `/get-paid` | `index.html`, `payouts-admin.html`, `get-paid.html`, `payouts.v1/`, `_sql/2026-12-26-payouts.sql` |
| [conversations](conversations.md) | posts, hub, `/conversations/drafts` | `conversations/`, `middleware.js`, `conversations-admin.html` |
| [pages-and-labs](pages-and-labs.md) | home, guides, gear, deals, 3D, tools, redirects | `vercel.json`, the page's own file |
| [tap-targets](tap-targets.md) | button and link height on phones | any page with buttons |
| [journeys](journeys.md) | paths that cross features | anything in `index.html` |

## Before you drive
1. The doctor command in `../../SKILL.md` ends with 0 console errors.
2. `node tools/verify-site/check-map.mjs <page>` runs that page's commands. With no page it runs them all, in about two and a half minutes. All pass on `main`, so a failure is your change or a stale map. Find out which before editing either.

## Reporting proof
- Name each way in that you drove and each one you skipped, with the reason. The page lists them. Driving only the easy one is not a pass for the feature.
- Open the screenshots. A command that passes proves only what its `--expect` lines say.
- If a fixture can't put the page in the state you need, add a fixture. If you still can't, write "unproven" and why. Never drop a step to make a run pass.

## Keeping it true
- A change to what a visitor can do updates its page in the same pull request.
- Each page has the same four headings: Sub-features, How a visitor gets there, Drive it, What fools a tester. Describe behaviour, not code. Only write a command you have run.
