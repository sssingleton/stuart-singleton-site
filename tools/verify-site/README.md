# verify-site

Local, offline proof for site and mr.manager changes. See `.claude/skills/verify-site/SKILL.md`.

```
node tools/verify-site/verify.mjs --tab review \
  --fixtures tools/verify-site/fixtures/master-review \
  --click "#mr-row-101 .mr-actions button:nth-child(2)"
```

Every feature's working commands are in `.claude/skills/verify-site/references/features/`. Run them all with `node tools/verify-site/check-map.mjs`, or one page with `check-map.mjs prints`.

Checked Dec 17 2026: passes on main (Master Review row renders, "Master is better" sends one `POST master_reviews`), and exits 1 when `loadMasterReview` is broken on purpose.
