---
name: reference-vercel-builds-usage-20261208
description: 2026-12-08: Vercel is on PRO (since 2026-12-03, not Hobby); usage ~ $13 of $20/mo, ~70% build minutes; previews now skipped (ignoreCommand), GitHub CI runs next build; only a commit's FIRST line can ask for [preview]
type: reference
---

- **Plan:** Vercel **Pro** since 2026-12-03. Older notes say Hobby (for
  example the daily-cron limit), which is no longer true. Usage and billing
  can be read with the Vercel MCP `list_billing_charges` (team
  `team_lw88MSRKwMoe8a5C9kQFsMrD`). The output is large; summarise it with a
  script.
- **Where usage goes:** on 2026-12-08, about $13 a month of the $20
  included. About 70% was Build CPU minutes, because every change was built
  twice (PR preview + production).
- **Since #396:** `vercel.json` `ignoreCommand` →
  `scripts/vercel-ignore-build.mjs`.
  - **Preview** builds are skipped ("Canceled by Ignored Build Step", which
    still counts as passing).
  - **Production** builds unless only tests, docs, scripts, migrations or
    CI config changed.
  - Anything unexpected builds.
  - GitHub CI runs `next build` on every PR with placeholder Supabase
    values. The pages that prerender from the database log the failed fetch
    and render empty, as designed.
- **Gotcha:** `[preview]` in a commit message forces a preview build, but
  only in the **first line**. #396's own commit body described the tag, and
  that built a preview.

**How to apply:** don't rely on Vercel preview URLs. Test on a local dev
server. Merges that only touch tests or docs won't redeploy, which is
expected. See [[reference-testing-and-ci]].
