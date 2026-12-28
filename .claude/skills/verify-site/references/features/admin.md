# mr.manager

## Sub-features
- Photos (add, tag, hide, list for sale, sets), Master Review, Analytics. Catalog has its own page.

## How a visitor gets there
- Stuart only: `/mr.manager`, sign in, choose a tab. `/mr.manager/catalog` asks for the same sign-in.

## Drive it
```bash
# Mark a master in Master Review
node tools/verify-site/verify.mjs --tab review --fixtures tools/verify-site/fixtures/master-review \
  --expect "#mr-row-101" --click "#mr-row-101 .mr-actions button:nth-child(2)" \
  --expect-write "master_reviews=>status:prefer_master"
# Print check: only a color, crop or look-alike difference has an approve button, and it names the exact files
node tools/verify-site/verify.mjs --tab review --fixtures tools/verify-site/fixtures/print-check \
  --expect "#pc-row-9001" --expect-gone "#pc-row-9001 .admin-btn" --click "#pc-row-9002 .admin-btn" \
  --expect-write "rpc.print_check_approve=>p_files:files-2" --expect-gone "#pc-row-9002"
# A photo held by the print check: its for-sale button turns the wait off
node tools/verify-site/verify.mjs --tab photos --fixtures tools/verify-site/fixtures/print-check \
  --expect-text "print file not matched" --click '.admin-photo-row[data-id="2"] [data-action="forsale"]' --expect-write "photos=>for_sale:false"
# Photos tab
node tools/verify-site/verify.mjs --tab photos --expect '.admin-tabpane[data-pane="photos"]'
# Analytics tab
node tools/verify-site/verify.mjs --tab analytics --expect '.admin-tabpane[data-pane="analytics"]'
# Catalog sign-in
node tools/verify-site/verify.mjs --route /mr.manager/catalog --fill "#le=>checker@verify.test" --fill "#lp=>mock" \
  --click "#lf button" --expect-gone "#lf"
```

## What fools a tester
- Never sign in to the live admin and never make a test admin. There is one access level, and it can change everything.
- The mock says yes to every sign-in. That a stranger is refused is decided by the database rules, which this tool does not run. A change to `_sql/` needs its own proof.
- With no fixtures the Photos and Analytics tabs are empty shells. The commands above prove they open, nothing more. Add rows for what you changed.
- Signing in sets a browser flag that turns off analytics and the Meta pixel. Don't test either from a signed-in run.
