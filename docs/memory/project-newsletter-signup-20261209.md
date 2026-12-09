---
name: project-newsletter-signup-20261209
description: 2026-12-09 footer "New arrivals by email" signup (migration 0110 newsletter_signups); COLLECTED ONLY, nothing sends to the list; /admin/newsletter export + remove; route answers the same for new and known emails
type: project
---

Footer form on every catalog page → `POST /api/newsletter` → one row per
lower-cased email in `newsletter_signups` (0110). `/admin/newsletter` shows
the newest 500, a CSV of all, and Remove (audit_log keeps only `p***@domain`,
so a removal request doesn't leave the address behind).

- **Collected only.** Nothing emails the list, no welcome email. The owner
  declined email nudges/digests before (the weekly Waiting email stays
  dormant), so sending anything — and an unsubscribe link with it — is a
  separate decision. The form copy promises no schedule on purpose.
- **Guards** (every `/api/*` is public): shared rate limit 5/hour per
  connection, a honeypot field `website` (filled = answered ok, not stored),
  email check + 254 cap, and the same `{ ok: true }` for new and existing
  emails so it can't be used to test who's subscribed.
- `source` is constrained to `'footer'`; a second placement needs the check
  constraint widened in a migration.
- In the nightly backup (`lib/backup.ts`, key `email`). Behind the dormant
  catalog gate like the other public forms.

**Why:** roadmap brainstorm "Newsletter / new-arrivals email signup", picked
2026-12-09 as the one unblocked small item.
**How to apply:** if asked to "send the newsletter", that's new scope: needs
sender choice, unsubscribe handling and the owner's OK, not just a loop over
this table.
