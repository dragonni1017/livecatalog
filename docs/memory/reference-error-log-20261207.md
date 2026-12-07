---
name: reference-error-log-20261207
description: 2026-12-07: server errors kept 90 days in error_log (0096) via instrumentation.ts; production-only; console.error is teed in, so routes need no changes
type: reference
---

Server errors live in `error_log` (migration 0096), shown on `/admin/errors`
with a red dashboard tile for unresolved errors in the last 24 h.

- Captured in `instrumentation.ts`: `onRequestError` (uncaught) **and** a tee
  of `console.error` (most routes catch and `console.error` their failures;
  a leading `[tag]` becomes the route). `logServerError()` exists for explicit
  job entries, but jobs that already `console.error` are covered, so adding
  it there double-counts.
- **Production deployment only** (`VERCEL_ENV === 'production'`, override with
  `ERROR_LOG_ENABLED=1/0`): local dev/start share the live DB and must not
  fill it.
- Everything is scrubbed first (`lib/error-scrub.ts`: emails, phones, JWTs,
  bearer/cookie/auth headers, `?t=`/token/key params, sb_secret_ keys, long
  tokens, and the literal values of any *KEY/SECRET/PASS/TOKEN* env var).
- Grouped per fingerprint per hour with a count; a 10 s per-instance throttle
  folds bursts into the next write. `log_error()` is security invoker on
  purpose (RLS keeps the public roles out). Rows older than 90 days are
  pruned by ~1 in 200 calls.

**Why:** Vercel Hobby keeps runtime logs 1 hour; overnight failures vanished.
**How to apply:** look here first when something "broke last night". If a
noisy expected message floods it, add it to `isNoise()` rather than removing
the console.error.
