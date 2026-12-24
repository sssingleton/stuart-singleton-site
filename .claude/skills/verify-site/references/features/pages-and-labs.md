# Other pages and tools

## Sub-features
- Home, `/whoami`, `/about`, `/contact`, `/gear`, `/deals`, `/guides`, `/3d`, the legal pages.
- Tools: `/sunbalance`, `/lut-converter`, `/sun-hue-sound`, `/fonts`.
- Old addresses that redirect, such as `/solar`.

## How a visitor gets there
- Home page links and the footer. Search. `/gear` and `/deals` from video descriptions, `/sunbalance` from the preset pack.

## Drive it
```bash
# Home
node tools/verify-site/verify.mjs --route / --expect 'button[onclick="openContact()"]'
# Guides
node tools/verify-site/verify.mjs --route /guides --expect "h1"
# Gear
node tools/verify-site/verify.mjs --route /gear --expect "h1"
# Sunbalance on a phone
node tools/verify-site/verify.mjs --route /sunbalance --phone --expect-text "Choose photo"
# LUT converter
node tools/verify-site/verify.mjs --route /lut-converter --expect "h1"
# Fonts
node tools/verify-site/verify.mjs --route /fonts --expect "h1"
# 3D prints
node tools/verify-site/verify.mjs --route /3d --expect "h1"
# An old address still lands
node tools/verify-site/verify.mjs --route /solar --expect-url /sunbalance
```

## What fools a tester
- `vercel.json` rules that depend on who is asking (link-preview bots, Pinterest) are skipped here. Test previews on the Vercel preview with a bot user agent.
- `/api/*` functions do not run here. Answers come from `api.<name>.json` fixtures, and `/api/geo` says US unless a fixture says otherwise.
- Tool pages take a file from the visitor. Opening the page is not a test of the tool. Do the conversion with a real file and look at the result.
- `/collections` shows a bare `{}` on the live site while no collection is published. Here it is a 404, because this server does not serve a folder's `index.json`.
