# QuickBooks questions for the bookkeeper: register sales and open invoices

*L & Y USA · prepared December 2026 · technical plan: `docs/ERPLY-SALES-TO-QUICKBOOKS-PLAN.md`*

## What's changing

The warehouse now rings up sales on **Erply's register**. Today those sales do
**not** reach QuickBooks on their own: only orders placed on the website
(lyusa.app) are entered into QuickBooks automatically. So every register sale
currently has to be typed into QuickBooks by hand, or the books miss it.

We can make register sales go into QuickBooks automatically, the same way
website orders already do. Before we build it, we need **your answers below**,
because each one changes how the sales are recorded.

**The main risk is a sale being entered twice** (once by hand, once
automatically). Question 8 sets the day the switch happens.

Please tick one option per question (or write your own) and send it back.
**Our suggestion** is marked where we have one.

---

**1. What should one register sale become in QuickBooks?**
- [ ] A **Sales Receipt** for each sale (paid on the spot). *Our suggestion for paid sales.*
- [ ] An **Invoice** for each sale (customer pays later). *Our suggestion only for sales put on account.*
- [ ] **One summary Sales Receipt per day** for each payment type (less detail; items not tracked per sale).
- Other / notes: ______________________________________________

**2. Walk-in customers** (no account picked at the register): which QuickBooks customer?
- [ ] One customer named **"Warehouse Walk-in"**. *Our suggestion.*
- [ ] Other: ______________________________________________

**3. Account customers** picked at the register: record under their own QuickBooks customer?
- [ ] **Yes.** Matched by exact name, then by a unique email; anything uncertain waits for a person to check instead of guessing. *Our suggestion (same as website orders today).*
- [ ] No, always use the walk-in customer.

**4. Payment types:** where should each go in QuickBooks?

| Erply payment type | QuickBooks payment method | Deposit to |
|---|---|---|
| Cash | | *Our suggestion: Undeposited Funds* |
| Card | | *Undeposited Funds* |
| Check | | *Undeposited Funds* |
| Wire transfer | | |
| "Credit invoice" (on account) | *An Invoice, not a receipt* | — |
| Gift card / store credit | | |

**5. Returns and refunds** at the register:
- [ ] A **Credit Memo** for each return. *Our suggestion.*
- [ ] A **Refund Receipt**.
- [ ] Other: ______________________________________________

**6. Sales tax:** Erply currently charges **no tax (0%)** on every sale.
- [ ] Correct: all warehouse sales are to resellers and tax-exempt.
- [ ] Some sales are taxable. Which QuickBooks sales-tax item or code applies? ______________________

**7. ly-usa.com orders** also show up in Erply. Do they get into QuickBooks today some other way (for example, typed in by hand)?
- [ ] **Yes**: leave them out of this, so nothing is recorded twice. *Our suggestion if they already reach QuickBooks.*
- [ ] **No**: include them.

**8. Start date:** from which day should register sales go into QuickBooks automatically?
- Start date: ____ / ____ / ________
- [ ] From that day, **nobody enters register sales into QuickBooks by hand**.

**9. Check before entering?**
- [ ] **Straight into QuickBooks**, holding back only sales whose customer can't be matched for a person to check. *Our suggestion.*
- [ ] Every day's sales wait on a screen for someone to approve first.

**10. Income account:** which QuickBooks income account should register sales use?
- [ ] The same account website orders use (**"Revenue"**). *Our suggestion.*
- [ ] A separate account for in-person sales: ______________________

---

## A separate question: open invoices

QuickBooks lists **a large number of invoices as still unpaid**, many of them
overdue and going back several years, most with no payment applied at all.
(Your **A/R Aging Summary** report in QuickBooks shows the same.) We think
the payments were recorded without being applied to the invoices, for
example taken as a Sales Receipt or a deposit, or paid cash on delivery.

We built a page where customers (and reps) can see their invoices and what
they owe, but we've **switched it off** until these balances are right, so
no customer sees a balance they don't really owe.

**11. Are QuickBooks' open invoices what customers really owe?**
- [ ] **No**: most were paid; the payments weren't applied to the invoices. We'll apply them / close them out in QuickBooks. *Then the customer page can be switched on.*
- [ ] **Yes**: these balances are real.
- [ ] Partly. Notes: ______________________________________________
- When should customers see their balances online? ____ / ____ / ________ (or "not yet")

---

**Anything else we should know** (how sales are entered by hand today, special cases):

________________________________________________________________

________________________________________________________________

**Answered by:** ______________________  **Date:** ____ / ____ / ________

*Until this is built, warehouse register sales must still be entered into
QuickBooks by hand. Erply's report Sales → Sales documents, filtered to the
"Warehouse" register, lists them.*
