---
name: feedback-qbxml-list-fields-20261208
description: 2026-12-08: a QuickBooks query that asks for every field can fail the whole pull with a generic "internal error" (statusCode 1000); always send IncludeRetElement for only the fields parsed; statusCode 1 = no match, not an error
type: feedback
---

The QuickBooks customer pull that worked on 2026-09-08 failed on its first
page on 2026-12-08 with only "There has been an internal error when
processing the request" (statusCode 1000). 0 customers were saved. The
request hadn't changed, and the item pull the same day was fine. Asking for
just the six fields the parser reads (`IncludeRetElement`, #386) made the
next pull bring in all 5,015 customers in under a minute.

Every query added since lists its fields: invoices (#394: TxnID, CustomerRef,
TxnDate, Subtotal) and the sales rep list (#401: ListID, Initial, IsActive,
SalesRepEntityRef). `IncludeRetElement` goes after the filters (MaxReturned,
ActiveStatus, date ranges) in qbXML element order, and a continued iterator
must resend the same filters.

A query that finds nothing answers **statusCode 1** ("did not find a
matching object"), severity Info. The parsers treat it as an empty success
(`parseInvoicePullRs`, `parseSalesRepQueryRs`).

**Why:** the error says nothing about the cause. The likely trigger is one
record with a field QuickBooks can't serialize, which fails the whole page.
Fewer fields also means smaller responses.
**How to apply:** any new Web Connector query lists its fields with
`IncludeRetElement` and handles statusCode 1. If a pull fails with 1000,
check the request's field list first. A deploy only takes effect on the next
Web Connector poll after it (one retry on 12-08 ran old code because it
started a minute before the deploy finished). See [[project-qb-item-pull]].
