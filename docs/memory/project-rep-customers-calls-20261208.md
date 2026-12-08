---
name: project-rep-customers-calls-20261208
description: 2026-12-08: how reps get their customers (QuickBooks Rep codes -> logins), the invoice history behind "gone quiet", call logging and results; state: 0 of 43 codes matched, open name questions
type: project
---

**The chain.** A QuickBooks customer's rep is its Rep code
(`qb_customer_directory.sales_rep`, from the customer pull, #384). A code
reaches a rep login through `qb_rep_map`, set on `/admin/customer-reps`. A
site assignment (`customer_rep_assignments`) beats the code, and a website
profile's rep comes last (`lib/customer-reps.ts effectiveRep`). Nothing is
written back to QuickBooks.

**Who each code is** comes from QuickBooks' own sales rep list (0108,
weekly). Suggestions use the person's name first (`nameFitsLogin`). As of
2026-12-08 that gives 12 codes / 942 of ~1,270 active buyers ready for Use
all. Open questions for the owner:
- QuickBooks has **two different people sharing a first name** twice: codes
  T and TLSHO fit one login, CML and CLSHO another. These are flagged and
  kept out of Use all.
- JASHO (66 buyers) and JACKY (18) may be one person who has an existing
  login. Unconfirmed.
- LA (62 buyers) and ML (45) are people with no login.
- **0 of 43 codes were matched** at the end of 2026-12-08, so every rep page
  still said "no customers".
- **Reps answer for themselves** (0109, `lib/rep-code-questions.ts`): the rep
  home page asks "is this code you?" for codes whose QuickBooks name (or
  letters) fit their login. A yes only waits; the office approves it on
  `/admin/customer-reps`, which maps the code and declines every other yes.
  Mapping a code by hand settles its answers the same way.

**History.** Wholesale sales live only in QuickBooks: Erply had 10 sales in a
year, and the website had 49 orders. The invoice pull (0105, weekly,
12 months, about 1.3 MB) feeds last invoice, Gone quiet 60/90 (872
customers on 12-08), the rep home's Call next, and Calls that worked
(30-day window). Calls are logged in `customer_followups` (0107, backed up).
Only 7 QuickBooks customers are jobs (Parent:Job), each with its own Rep, so
invoices match by ListID with no roll-up.

**Why:** the user wants each rep to have a customer list and follow-ups. All
of it is dormant until the codes are matched.
**How to apply:** check `qb_rep_map` before assuming reps see anything. Don't
guess which of two same-named people a login is. Real staff names stay out of tests
(the repo is public); use invented names. See [[project-qb-customer-matching]].
