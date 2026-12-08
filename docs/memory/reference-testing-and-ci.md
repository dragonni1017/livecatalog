---
name: reference-testing-and-ci
description: Where tests live and what runs when — offline vitest suite + GitHub Actions CI (since 2026-10-16), opt-in live e2e script; how to test a public route's guards without a DB
type: reference
---

- **`tests/*.test.ts` (vitest, `npm test`)** are offline unit tests: 30 files
  and 413 tests as of 2026-10-16, running in about a second. Env is stubbed
  per test. Nothing touches Supabase.
- **`.github/workflows/ci.yml`** runs typecheck, `npm test` and `npm run lint`
  on every PR and on every push to `main`, with no secrets. Lint *errors*
  fail it; warnings (unused vars in one-off `scripts/`) don't. Since #396
  (2026-12-08) it also runs `next build` with placeholder Supabase values,
  and Vercel no longer builds PR previews (see
  [[reference-vercel-builds-usage-20261208]]).
- **`E2E_LIVE=1 npm run test:e2e:browser`** (`scripts/e2e-browser.mjs`) is
  the real-Chrome live check: guest / customer / rep, saved orders (units,
  custom prices, resume in a fresh browser) and rep customers (Rep code,
  Start an order, Suggest missing info), Rep code answers (test-only E2E
  codes, never a real one) and logging calls, with axe scans. Point it at
  the live site with `E2E_BASE_URL=https://lyusa.app`. It doesn't submit
  orders (that emails the office). Admin pages (dashboard tile, Approve /
  Decline, Calls that worked) run only with `E2E_ADMIN_TOTP` set to the
  dev server's `ADMIN_TOTP_SECRET`: start `next dev` with a throwaway one
  (plus `TITAN_SMTP_HOST=127.0.0.1 TITAN_SMTP_PORT=9` so no email leaves).
- **`scripts/e2e-live.mjs` (`E2E_LIVE=1 npm run test:e2e`)** runs against
  the **live** project. It needs `npx next dev -p 3456` running first. It
  creates `e2etest-*@example.com` users, exercises certificates, the address
  book, the line card and funnel tracking with real session cookies, then
  deletes everything (and sweeps a crashed run's leftovers at start). It
  never runs in CI, and refuses to start without `E2E_LIVE=1`.
- **Pattern for public `/api/*` route guards**
  (`tests/account-routes.test.ts`): mock `lib/auth-server` for the session,
  and mock `getAdminClient` with a Proxy that **throws on any access**. Each
  rejection case then also proves the request never reached the DB. Verified
  by breaking two guards on purpose: the tests failed.
- `/api/track` is tested in mock mode (`NEXT_PUBLIC_SUPABASE_URL` stubbed
  empty). It validates exactly as in prod but doesn't insert. Use a fresh
  `x-forwarded-for` per request, or the module-level 60/min limiter kicks in.

**Why:** a session on 2026-10-16 wrongly claimed the repo had no tests, and
wrote and deleted a throwaway live-check script for every feature.
**How to apply:** check `tests/` before saying something is untested, and
extend the suite or `e2e-live.mjs` instead of writing one-off checks.

**Branch protection on `main` (since 2026-10-16):** the CI job `check`, from
the GitHub Actions app (app_id 15368), must pass before anything lands on
`main`. Direct pushes are rejected too ("Required status check "check" is
expected"), so every change goes through a PR. `enforce_admins` is on, so the
owner can't bypass it either. Force-push and deletion of `main` are blocked.
There's no review requirement (one developer can't approve their own PR) and
no "up to date" requirement, so merges don't need a rebase first. A
`gh pr merge` fails while `check` is still pending: wait for it, then merge.
To change the rule: `gh api repos/dragonni1017/livecatalog/branches/main/protection`.
