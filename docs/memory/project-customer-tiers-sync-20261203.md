---
name: project-customer-tiers-sync-20261203
description: 2026-12-03 /admin/customer-tiers (0086, #329) sets Erply group + lyusa.app tier; customer sync re-armed (#330) behind SYNC_CUSTOMERS_ENABLED, Woo creates behind a second switch because ly-usa.com's New account email is ON
type: project
---

**State on 2026-12-03:** 3,462 of 3,485 Erply customers in Wholesale, 5 Retail,
1 Exclusive, 17 in Erply's "Default group", none in Distribution-Chain. lyusa.app
had a tier (`customers.price_tier_code`) for 2 customers. So the Dec 1-2 tier price
lists ([[project-case-price-tiers-20261201]]) reach almost nobody but Wholesale.

**Tier screen (#329):** `/admin/customer-tiers`, `lib/customer-tiers.ts`, copy
table `erply_customers` (0086, applied 2026-12-03; filled by "Refresh from Erply",
~11s). Set tier = audit row, Erply bulk `saveCustomer` groupID, read back with
`getCustomers customerIDs=`, then the copy and a `customers` row per address.
Nothing is suggested: tiers are the owner's call ([[project-erply-customer-tiers]]).

**Erply facts proven live 2026-12-03:** the classic bulk API works for customers:
POST `requests=[{requestName:'saveCustomer', requestID, customerID, groupID}]`,
up to 100 per HTTP call, each sub-request answers in `requests[].status`.
Tested on the two `@example.invalid` test customers (13037 group 14, 13038 group
21), restored after. 375 customers have no email, 25 hold several addresses in one
field; `lib/customer-emails.ts splitCustomerEmails` is the one way to match them.

**Customer sync (#330):** `lib/customer-sync.ts`. Cron back at 09:00 UTC on
`/api/sync/customers?apply=true` (the plain path is a dry run). Still inert until
`SYNC_CUSTOMERS_ENABLED=true` in Vercel (not set as of this note). Creates over
`SYNC_CUSTOMERS_MAX_CREATE` (50) refuse the whole run. ly-usa.com account creation
needs `SYNC_CUSTOMERS_CREATE_WOO=true` as well: WooCommerce's "New account" email
is **enabled** (read via `GET wc/v3/settings/email_customer_new_account`), so an
API-created account emails the customer. Dry run of the new code: 38 Erply creates
(Woo signups, go in as Retail), 20 links, 11 Woo creates held, 6 skipped because
their ly-usa.com account is already linked to another Erply record (shared
address), 0 errors. 18 of 21 multi-address entries left the hard-coded skip list.

**How to apply:** after the first live run, check audit_log
`customer_sync_*` rows and Erply's customer count (expect +38). See
[[project-erply-duplicate-customer-incident]] before touching the create paths.
