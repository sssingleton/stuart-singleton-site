# verify-site

Local, offline proof for site and mr.manager changes. See `.claude/skills/verify-site/SKILL.md`.

```
node tools/verify-site/verify.mjs --tab review \
  --fixtures tools/verify-site/fixtures/master-review \
  --click "#mr-row-101 .mr-actions button:nth-child(2)"
```

Checked Dec 17 2026: passes on main (Master Review row renders, "Master is better" sends one `POST master_reviews`), and exits 1 when `loadMasterReview` is broken on purpose.
