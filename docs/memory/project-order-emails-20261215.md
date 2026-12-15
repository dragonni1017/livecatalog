---
name: project-order-emails-20261215
description: 2026-12-14/15 order email gotchas: reps' alert replied prices to buyers who saw none (fixed #445); e2e test carts bounced the midnight reminder (fixed #442); SALES_ALERT_FROM sales@ refused by Titan so ALL email goes from the SMTP login mailbox, the user's own (waiting on the user)
type: project
---

**Reps' order alert leaked prices (fixed #445, 2026-12-15).** With
`prices_require_tier` on, a buyer without a tier checks out without seeing a
price and gets a price-free confirmation. But the reps' alert listed every
price, put the total in its subject and set Reply-To to the customer ("Reply
to this email to reach the customer directly"), so a rep's reply quoted the
prices to them. Now, when the buyer saw no prices: no total in the subject,
a don't-forward warning, no Reply-To. Alerts sent before 2026-12-15 still
reply to the customer. Already price-free for such a buyer: confirmation,
order page, My orders, status/shipped emails.

**Midnight bounces (fixed #442, 2026-12-14).** The browser e2e types
`e2etest-…@example.com` into the cart; its cart session was never cleaned up,
and the abandoned-cart email (inside `/api/sync`, cron 08:00 UTC = midnight
Pacific) bounced off one per run (32 on Dec 10-11). Now the reminder skips
reserved/test domains (`isUndeliverableEmail`) and the e2e cleanup deletes
e2etest cart sessions. First night after: 0 sent to test addresses. 41
leftover rows were deleted with `data/delete-test-cart-sessions-20261214.mjs`
(snapshot + audit_log).

**OPEN, waiting on the user: every email goes out from the user's own mailbox.**
`SALES_ALERT_FROM` is sales@ly-usa.com, but the SMTP login is
the user's own mailbox and Titan refuses it ("553 Sender address rejected: not
owned by user"); lib/email.ts retries from the mailbox, logged
`sent_fallback`. 64 of 64 emails since 2026-12-04, customer confirmations
included. Fix is the user's: make sales@ an alias of that mailbox in Titan, or
switch `TITAN_SMTP_USER`/`PASS` to the sales@ mailbox in Vercel; then /admin/emails
"Send test email" should log `sent`. The app's setup checklist
(lib/setup-steps.ts) already says the same.

`email_log`'s timestamp column is `sent_at` (no `created_at`).

Related: [[project-case-break-pricing-20261214]], [[project-manager-approval-20261209]].
