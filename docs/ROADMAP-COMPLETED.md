# L&Y USA Catalog — Completed

Split out from `docs/ROADMAP.md` on 2026-07-02. Everything below is shipped/done.
Companion file: `docs/ROADMAP-OPEN.md` (everything not yet done).

**133 items completed** (125 shipped-feature bullets + 8 checked-off backlog/design items; ✅ lines counted 2026-12-15, the prose sections such as Reps and their customers aren't itemized).

---

## Shipped Features

### Catalog (public-facing)
- ✅ Product grid with search (name + SKU), category filter, in-stock filter, pagination
- ✅ Product detail page — image, price, description, pack quantity, stock badge, barcode
- ✅ Category navigation — sidebar on desktop, tabs on mobile
- ✅ Related products ("More in this category") on product detail page
- ✅ Back-in-stock notification — email capture on out-of-stock products, auto-fires on restock
- ✅ SEO metadata + Open Graph per product page
- ✅ schema.org Product structured data on product pages (`lib/product-jsonld.ts`, tested); was still listed as an idea until 2026-10-16
- ✅ ISR caching (10-min revalidate) on product pages
- ✅ L&Y USA logo branding on header, product, and cart pages
- ✅ Sitemap + robots.txt
- ✅ Curated/seasonal collections (2026-10-16): `/collections/<slug>` pages, listed in the catalog menu while live (optional Pacific-time date window), managed at `/admin/collections` by pasting SKUs; printable via the line card (migration 0059)
- ✅ Homepage collection strip (2026-10-16): "Shop collections" cards on the landing view (cover image or a 2×2 product-photo mosaic), optional cover upload per collection (migration 0060)

### Cart & Ordering
- ✅ Add to cart (product cards + detail page), persistent via localStorage
- ✅ Cart page — quantity controls, line totals, subtotal, order minimum enforcement
- ✅ Quick Order page — SKU-based bulk add
- ✅ Checkout form — name, email, phone, company, PO number, notes, CC email field
- ✅ Sales rep pre-fill via `?rep=` URL param (`RepCapture` component)
- ✅ Server-side order minimum enforcement (re-validated on submit)
- ✅ Order submitted → saved to Supabase as `order_request` with snapshotted line items

### Order Notifications (email)
- ✅ Rep notification email on every new order — full order detail sent to `sale@ly-usa.com`
- ✅ Customer confirmation email on submit — includes reference code + order status link
- ✅ CC sales rep email field on checkout (optional, forwards a copy to rep)

### Order Status (customer-facing)
- ✅ Order status page at `/order/ORD-YYYY-XXXX` — status badge, items, subtotal, date
- ✅ "Reorder all items" button — adds past order back to cart in one click
- ✅ Status stages: Received → In Progress → Confirmed → Closed

### Customer Accounts (public-facing)
- ✅ Email/password login + registration (Supabase Auth) — `/login`, `/register`
- ✅ Forgot-password / reset-password flow — **shipped but non-functional in
  production from the day the `lyusa.app` domain went live until 2026-09-09;
  see "Auth & account management (2026-09-09)" below for the four independent
  causes and their fixes**
- ✅ `/account` — profile details + order history (matched by email)
- ✅ `/account/settings` — edit profile
- ✅ Resale / tax-exempt certificate upload on `/account` (2026-10-16): private bucket, reviewed on `/admin/resale-certificates`, badge on the admin order detail page (migration 0057)
- ✅ Ship-to address book (2026-10-16): saved addresses managed on `/account`, a "Ship to" picker and "save this address" checkbox in the cart for signed-in buyers (migration 0058)

### Admin Dashboard
- ✅ Password-protected admin at `/admin` (single shared `ADMIN_PASSWORD` env var)
- ✅ Products & Stock page — full product list with search, category/visibility/active filters
- ✅ Inline stock adjustment per product (add/remove units with reason)
- ✅ Product visibility toggle (manually hide/show without deactivating)
- ✅ Inline product edit (name, description, image URL)
- ✅ Orders list — search by customer/reference, filter by status and QB-entered flag
- ✅ Order detail page — full customer info, items, rep, PO, QB toggle, print/Excel/customer-view links
- ✅ "Customer view ↗" button on admin order detail (previews what the customer sees)
- ✅ Printable sales order PDF per order (`/admin/orders/[id]/print`)
- ✅ Excel export per order (`/admin/api/orders/[id]/excel`)
- ✅ CSV bulk export of all orders (`/admin/api/orders/export`)
- ✅ QuickBooks "entered" toggle per order (manual QB Desktop workflow)
- ✅ Sales rep attribution + PO number fields on orders
- ✅ Printable wholesale price list (`/admin/price-list`) — filterable by category
- ✅ Photo line card (`/admin/line-card`, `/rep/line-card`, 2026-10-16): printable photo grid by categories or a pasted SKU list, prices on/off, in-stock only, 3 or 4 per row, custom title; saved with the browser's Save as PDF; only visible, priced products
- ✅ Priced line cards and price lists (2026-10-16): "Prices at" catalog / an active tier / a customer profile, on the line card (admin + rep) and `/admin/price-list`, using the same `applyTierDiscount` math as orders
- ✅ QR codes on line cards (2026-10-16): optional `qr=1`, one vector QR per card linking to `https://lyusa.app/product/<id>`; a test decodes the printed path back to the URL
- ✅ QR scan tracking (2026-10-16): line-card QR links carry `?src=qr`; the product page tags that view `source=qr` (migration 0062) and cleans the URL; `/admin/analytics` shows scans, scanners and their add-to-cart / cart / quote follow-through
- ✅ Rep dashboard (2026-10-16): `/rep/quotes` (a rep's own quotes, this-month / open / converted totals) and `/admin/reps` rebuilt (one row per rep account, date range, open-quote value, last quote, unlinked legacy names listed apart); shared rule in `lib/rep-attribution.ts`
- ✅ Customer order portal additions (2026-10-16): order page shows customer, ship-to, PO and notes plus a Print / Save as PDF quote layout (site chrome hidden in print); per-order Reorder on `/my-orders`
- ✅ Resale certificate expiry emails (2026-10-16): nightly, once per certificate — a reminder at ≤30 days and an expired notice within 30 days of expiry; stamped only after a successful send; shown on `/admin/resale-certificates` and in sync run history (migration 0063)
- ✅ US state picker (2026-10-16): ship-to state is a picker in the cart and address book (`lib/us-states.ts`), orders store the two-letter code, existing free-text values cleaned (Fl/Tx/Texas/Nv)
- ✅ Promo codes (2026-10-16): `/admin/promotions` (0064); percent off with date window, collection/category scope, minimum order and usage cap; each line gets the better of the buyer's usual price and the code, never stacked (`lib/promotions.ts`); use claimed atomically before the order saves; shown on cart, order pages and the QuickBooks memo
- ✅ Import page — drag-and-drop Excel, diff preview, one-click confirm
- ✅ Import history log (`/admin/imports`)
- ✅ Sync page — manual Erply sync trigger + status (`/admin/sync`)
- ✅ Analytics dashboard (`/admin/analytics`):
  - Orders over time chart (30-day bar chart)
  - Total orders, quote value, conversion rate
  - Most viewed products (from `analytics_events` table)
  - Top search terms

### Inventory Alerts
- ✅ Low-stock email alert — fires when products drop to/below threshold (default: 5 units)
- ✅ De-dupe: each product only alerts once per restock cycle
- ✅ Alert recipient: `sale@ly-usa.com` via Titan SMTP
- ✅ Triggers on: Excel import + daily cron (even when Erply is unconfigured)
- ✅ Back-in-stock alert — auto-emails subscribers when a restocked product comes back in stock

### Tracking & Analytics
- ✅ Product view tracking (`/api/track` — fires on every product detail page load)
- ✅ Search term tracking (fires on debounced search input)
- ✅ Orders tracked in `order_requests` + `order_items` tables
- ✅ Erply → catalog auto-sync is live: nightly cron (08:00 UTC) against real Erply since ~2026-09-23, confirmed 2026-10-16 (3,215 products updated, 65 stock adjustments in one run); each run recorded in `sync_runs` and shown on `/admin/sync` with a health banner (migration 0061)
- ✅ Visitor funnel on `/admin/analytics` (2026-10-16, #117): visited → added to cart → opened cart → submitted quote, as distinct anonymous visitors per period. Tracking started 2026-10-16 (migration 0056, `lib/track.ts`), so there is no earlier funnel data

### Infrastructure
- ✅ Vercel deployment with auto-deploy on push
- ✅ Daily cron job at 8am (Erply sync + low-stock check)
- ✅ Supabase RLS — all public tables locked; admin reads/writes via service-role key
- ✅ Cloudinary image CDN with responsive transforms
- ✅ Catalog access code gate built (env-var activated, currently dormant)
- ✅ Custom domain **`lyusa.app`** live (confirmed 2026-10-01). `www.lyusa.app`
  and `livecatalog.vercel.app` both redirect to it, and `metadataBase`, the
  sitemap and robots point at it. It replaced the planned
  `lyusacatalog.com`, which was never bought and has no DNS.

### Recently Shipped (as of 2026-06-29)
- ✅ Buyer profiles & pricing — `customers` table + `/admin/customers`; order detail page shows buyer discount + discounted subtotal
- ✅ Favorites / saved list — heart button on cards + `/favorites` page
- ✅ Search autosuggest/typeahead — dropdown with image, name, SKU, category
- ✅ Best-sellers section on homepage (from `analytics_events`)
- ✅ Date range filter on analytics (7D / 30D / 90D / All time)
- ✅ Bulk stock adjustment — checkboxes + sticky bar on admin products page
- ✅ "Searched, zero results" report — `/admin/zero-results`
- ✅ Price-per-case display alongside price-per-unit
- ✅ Remember contact info across visits (name/email/company/PO)
- ✅ Admin 2FA (TOTP) — `/admin/2fa-setup`
- ✅ Audit log — stock + order/QB changes → `/admin/audit-log`
- ✅ Abandoned-cart reminder email
- ✅ Per-product reorder thresholds
- ✅ New Arrivals category
- ✅ Multiple images per product + gallery
- ✅ Barcode scan-to-search
- ✅ CSV bulk order upload (Quick Order page)
- ✅ Save cart as draft
- ✅ Rush / required-ship-date flag
- ✅ Price range filter

### Recently Shipped (as of 2026-07-02)
- ✅ Quantity-break / volume discount pricing — `volume_tiers` on products, applied on product detail page, cart, order rules, and admin product edit / bulk stock tools
- ✅ "Customers also ordered" cross-sell — co-purchase query against `order_items` on the product detail page
- ✅ Net-terms / credit application — customer-facing form (`/credit-application`), `credit_applications` table, API route, admin review dashboard (`/admin/credit-applications`)
- ✅ Packing slip generation — `/admin/orders/[id]/packing-slip`
- ✅ Erply/Woo webhook endpoints for real-time stock sync — `/api/webhooks/erply`, `/api/webhooks/woo` (update `stock_qty` immediately on incoming events; both now also trigger the low-stock check directly, not just the daily cron)
- ✅ **QuickBooks customer matching before auto-create** (2026-09-08) — auto-sync used to check only an explicit `qb_customer_links` row, then fall straight to QuickBooks' exact-name, email-less `CustomerQueryRq`, so a customer already in QuickBooks under different spacing ("Nation wide wholesale" vs "Nationwide Wholesale") got a duplicate created. Now consults the pulled `qb_customer_directory` first, tiered: unique email → auto-link; unique name once whitespace/case/punctuation are stripped → auto-link; anything less certain is held at `qb_sync_queue.status = 'needs_review'` for admin confirmation rather than guessed at. Migrations `0043`, `0044`.
- ✅ **Fixed: customer pull could never finish unless orders were queued** (2026-09-08) — `receiveResponseXML` reported progress 100 whenever the sync queue was empty, which QBWC reads as "conversation over"; it hung up mid-pull and the next poll died on a stranded iterator. Earlier pulls only ever completed because pending orders coincidentally held progress at 50.
- ✅ **Merged/deleted QuickBooks customers self-heal** (2026-09-08) — after a cleanly completed pull, links pointing at a ListID no longer in QuickBooks are dropped so the tiered match re-resolves that buyer. Previously a merge in QB Desktop left the link pointing at a retired ListID with nothing to notice.

---

### Auth & account management (2026-09-09)

Customer password reset had been dead since the `lyusa.app` custom domain went
live. Four independent causes, each sufficient on its own, and every one failed
silently — the customer saw "Check your email" and nothing arrived, or a link
that landed nowhere. All four verified fixed against production.

- ✅ **Supabase redirect allow-list** — `lyusa.app` was never added, and GoTrue
  does not reject an unlisted `redirect_to`: it silently substitutes the Site
  URL. Reset links landed customers on the homepage of a *different* domain
  with no callback and no session. Allow-list + Site URL corrected (dashboard,
  not code). Probe the allow-list with `admin.generateLink` — it reports the
  substitution — before reading application code next time.
- ✅ **PKCE device-locking** — recovery used PKCE, which keeps its code verifier
  in browser storage on the device that *requested* the reset, so the emailed
  link only worked in that one browser. Recovery is now requested over the
  implicit flow (`lib/auth-client.ts` → `getRecoveryClient`). Note: the first
  attempt at this was inert because `@supabase/ssr`'s `createBrowserClient`
  hard-codes `flowType: "pkce"` *after* spreading caller options — it must be
  supabase-js `createClient`. Assert the resulting client's `.auth.flowType`
  rather than trusting the option.
- ✅ **SMTP sender rejection** — Supabase custom SMTP had Sender email
  `sale@ly-usa.com` but Username `dragon@ly-usa.com`. Titan is a mailbox
  provider, not a relay, and rejects any sender it doesn't own
  (`553 5.7.1 ... not owned by user`). Supabase surfaced that as a bare 500
  with an empty body, which rendered to customers as `{}`. Sender and Username
  must match exactly.
- ✅ **`/reset-password`** (`app/(catalog)/reset-password/page.tsx`) — the old
  flow only understood the PKCE `?code=` grant; every other shape dead-ended at
  a blank login form. Now accepts all three grants GoTrue can send (`?code=`,
  `?token_hash=`, `#access_token=`) and states a reason when it can't establish
  a session. Exempted from the `CATALOG_ACCESS_CODE` gate, which would
  otherwise bounce reset links to `/enter` and destroy the single-use grant.
- ✅ **Honest auth errors** (`lib/auth-errors.ts`) — `resetPasswordForEmail`'s
  error was discarded entirely, so SMTP and rate-limit failures still rendered
  "Check your email"; the callback's `?error=` was never displayed at all.
  Empty-body 500s, rate limits, and unconfirmed-email cases now map to text
  that says what happened.
- ✅ **`/admin/users` is a full account manager** — was read-only. Role filter,
  search, inline email edit, role change, deactivate, delete, send-reset, and
  a pinned Actions column (it previously sat off-screen inside a horizontally
  scrolling 8-column table, hiding every control including Delete). Demoting to
  customer *deletes* the `role` key rather than writing `"customer"`, matching
  how every existing role check reads a missing key. Deleting a rep attributed
  to orders is blocked by counting `order_requests` first — GoTrue wraps the FK
  violation as a generic "Database error deleting user", so matching on the
  message can't explain it; nulling `rep_user_id` would destroy order
  attribution and is deliberately not done.
- ✅ **Email-free account paths** — `+ Create account` (pre-confirmed, no signup
  mail) and per-row `Set password` (also confirms the address, since an
  unconfirmed account can't sign in even with a correct password). Supabase Auth
  email is rate-limited per project and confirmation is required at signup, so a
  customer who can't receive mail otherwise has no self-service route in.
- ✅ **Admin API session errors** — middleware gated `/admin/api/*` by
  redirecting to the HTML `/admin/login` page; `fetch` follows the redirect, so
  every admin screen's `res.json()` threw on HTML and reported "Network error"
  when the real cause was an expired session. Middleware now returns `401` +
  JSON, and 18 admin components moved onto a shared reader
  (`lib/admin-fetch.ts`) that checks `res.ok` before parsing.

### Product carton measurements (2026-09-11 → 2026-09-14)

Groundwork for warehouse bin capacity planning ("how many cases of this SKU
fit in bin 01-03-2"). Nothing in the repo held a weight or a dimension before
this. Migration `0045`; see `docs/memory/project-product-measurements.md` for
the gotchas.

- ✅ **`case_*` / `unit_*` measurement columns on `products`** — units are in
  the column names (`case_weight_lb`, `case_length_in`) because the upstream
  data is inches and pounds while WooCommerce's store settings declare kg/cm
  and are mislabelling the same values. A bare `weight` column would have
  invited a 2.2×/2.54× error. Case and unit are separate because Erply
  physically cannot hold both — one dimension triple per product, and its
  native packaging fields are unused on all 3,076 active products, which is
  why Supabase is the system of record here and not a cache.
- ✅ **Backfilled 2,352 of 3,222 active products** from Erply with a
  WooCommerce fallback. The two systems agree exactly — 0 of 3,160 compared
  fields differed by more than 2% — so there was no reconciliation problem.
- ✅ **xlsx round trip** for the remaining gap —
  `scripts/build-measurement-worklist.mjs` exports the outstanding list,
  `scripts/import-measurement-worklist.mjs` reads hand measurements back as
  `manual`, rejecting unparseable, ambiguous, zero, out-of-bounds and
  unknown-SKU rows rather than writing them.
- ✅ **28 products quarantined as physically impossible** rather than counted
  as measured — 26 carry a dimension of exactly `0.2` (one repeated
  placeholder, all floral paper) and the rest imply a density above lead.
- ✅ **`/admin/measurements`** — per-product editing tabbed by
  needs/implausible/measured, ordered by stock on hand, showing pack spec and
  units-per-case as the context that makes a figure checkable by eye.
- ✅ **Measurement provenance is ownership, not a flag** — the backfill
  refreshes only rows it wrote (`erply`/`woo`) and merely tops up the empty
  fields of anything else, without claiming it. Caught because 196 rows held
  hand-entered dimensions with a NULL source from direct table-editor edits,
  all of which the first version would have overwritten.
- ✅ **Fixed 560 products silently missing from the measurements screen** —
  `range()` pagination over `stock_qty desc` isn't stable when 3,222 rows
  share 61 distinct values; ordered by unique `sku` now.

Per-piece (`unit_*`) measurement was **descoped 2026-09-11**: bins hold sealed
cases, so carton figures are the whole job. The columns stay as headroom.

Still blocked: the capacity calculation itself. Erply's bin records carry no
dimension or weight-limit fields at all — only a bare `maximumAmount`, unset
on all 518 bins — so bin sizes have nowhere to live in Erply.

### Reps and their customers (2026-12-07 → 2026-12-08)

- **Customer sales reps** (#384, migration 0101): each QuickBooks customer's
  Rep code is read in; codes map to rep logins on `/admin/customer-reps`,
  a rep set on the site wins; reps see My customers and each customer's
  info and order history. Suggested login per code (#392, #401, #402) from
  QuickBooks' own sales rep list (0108); reps can say which code is theirs
  and the office approves (#405, 0109).
- **Saved orders** (#385, 0102): save a cart with its whole form (units,
  custom prices, notes, PO, tier) and resume it later, for customers, reps
  and admin. Reps can start an order for a customer (#387).
- **Reps suggest missing customer info** for the office (#388, 0103).
- **QuickBooks invoice history** (#394, 0105, weekly, 12 months) behind
  last invoice, Gone quiet 60/90 days (#397), the rep home summary and Call
  next (#400), follow-up calls (#399, 0107) and Calls that worked (#403).
- **Keeping the services small**: nightly clean-up (#395), database size vs
  the Supabase free plan on `/admin/database` (#397, 0106), Vercel builds
  production only with the build check in GitHub CI (#396).
- **Background jobs panel** also checks backup completeness, the nightly
  clean-up and the QuickBooks pulls (#405).
- Photos: Add photo on every shot-list row (#393); a product hidden only for
  a missing photo shows itself once it has one (#390, 0104).
- Backups include this week's tables, with a test that fails when a new
  table is on neither list (#389).
- Browser e2e covers saved orders, rep customers (#391), Rep code answers
  and calls (2026-12-08).
- **Customer ship-to for rep orders** (2026-12-09, `lib/customer-ship-to.ts`):
  a rep's Start an order brings the customer's saved addresses (if they have
  a website account) and their past orders' ship-to; the cart prefills the
  first and the picker lists the customer's addresses, not the rep's own.
- **Newsletter signup** (2026-12-09, migration 0110, `lib/newsletter.ts`):
  "New arrivals by email" in the site footer; `/api/newsletter` is rate
  limited (5/hour, shared), has a honeypot and answers the same for new and
  known emails. `/admin/newsletter` lists signups, downloads a CSV and removes
  one on request (audited with a masked address). Collected only: nothing is
  emailed to the list.
- **Product comparison** (2026-12-09, `lib/compare.ts`, `/compare`): a
  Compare button on product pages keeps up to 4 product ids in the browser;
  `/compare?ids=` (shareable) shows photo, price, pack, order-by units,
  stock, SKU, category, description and Add to cart side by side, following
  the display settings and the approved-customers price rule. Hidden or
  inactive products are left out; not indexed by search engines. Product
  cards in listings have a Compare checkbox too, with "View N →" once two
  are ticked.
- **"Usually buys" for reps** (2026-12-09, migration 0111,
  `lib/usually-buys.ts`): the weekly QuickBooks invoice pull also brings line
  items (`qb_invoice_lines`, 12 months); a rep's customer page lists that
  customer's regular items (invoices with it, last ordered, last qty) matched
  to storefront products, and "Start an order with N items" fills the cart
  with one pack (or piece) of each. A pull QuickBooks refuses while asking for
  lines restarts headers-only, so "gone quiet" never depends on lines.
- **Rep activity for the office** (2026-12-09, `lib/rep-activity.ts`,
  `/admin/rep-activity`): one row per rep login (plus any address customers
  point at without a login): customers, bought this year, gone quiet 60/90+
  days and how many of those nobody called in 14 days, calls this week and in
  30 days (with "will order"), last call, open saved orders and the oldest;
  plus how many QuickBooks customers have no rep. Read-only.
- **Manager approval for rep custom prices** (2026-12-09, migration 0112,
  `lib/manager-approval.ts`): an order where a rep typed a hand price is held;
  the office can't mark it Converted (queues QuickBooks) or tick "entered in
  QuickBooks" until an admin presses "Approve custom prices" on the order page,
  which shows each hand price against the usual one. Dashboard tile and an
  orders-list filter/badge for held orders. Orders without hand prices are
  unchanged.
- **Outbound webhooks for order events** (2026-12-09, migration 0113,
  `lib/webhooks.ts`, `/admin/webhooks`): admin-managed https endpoints get a
  signed JSON POST (HMAC-SHA256 over "timestamp.body") on order.created and
  order.status_changed, sent after the response; every delivery is logged
  (30 days) with Resend, plus Send test event and New secret per endpoint.
  Private / local addresses refused, redirects not followed, 8 s timeout.
- **Low-stock alert settings in the admin** (2026-12-09, migration 0114,
  `lib/alert-settings.ts`): next to the on/off switch on /admin/products,
  "Settings" sets the default reorder threshold and up to 5 recipients
  (empty = the REORDER_THRESHOLD / REORDER_ALERT_TO env vars, as before);
  the chip shows what's in effect. Per-product thresholds (Threshold column)
  still win. Catalog health judges "recipient set" by the effective list.
- **Best Sellers and "Customers also ordered" from real sales** (2026-12-09,
  migration 0115, `lib/sales-stats.ts`): the nightly job (or "Rebuild sales
  summaries now" on /admin/quickbooks/customers) turns the QuickBooks invoice
  lines into per-product stats, same-invoice pairs and per-customer reorder
  rhythms. Best Sellers ranks by stores that ordered in 90 days (was: page
  views in 30 days); product pages suggest items on the same invoices (3+
  together; was: website orders only). Both fall back to the old way until
  the first summary exists.
- **Slow-moving stock report** (2026-12-09, `lib/slow-movers.ts`,
  `/admin/slow-movers`): stock on hand with no QuickBooks sale in 12 months
  or only 1-2 invoices (from `product_sales_stats`), biggest stock value
  first; filters for sales, storefront visible/hidden, department, and
  placeholder stock (the fake 1000, left out by default); CSV of all rows.
  Products added in the last 90 days are left out. Report only.
- **"Due to reorder" for reps** (2026-12-09, `lib/due-to-reorder.ts`, no
  migration: reads `customer_item_cadence` from 0115): an item a customer
  bought on 3+ dates is due once the days since the last purchase pass 1.25x
  its median gap, until 3x (then likely lost); gaps over 120 days (seasonal)
  are left out; storefront products only. Rep home "Due to reorder" list
  (customers with due items, most first); on the customer page an amber
  "Due to reorder" box with "Start an order with the N due items" and a "Due"
  badge in Usually buys; a "Due to reorder" column on Rep activity.
- **SKU match report** (2026-12-09, `lib/sku-match.ts`, `/admin/sku-match`):
  the share of invoiced dollars whose QuickBooks SKU matches a catalog
  product; QuickBooks SKUs with sales but no product (most stores first,
  with the item directory's description, Add / "Add the top 20" links to
  New products); possible mix-ups (a unique loose match ignoring case,
  spaces, dashes and -PK/-CS endings); and catalog products QuickBooks still
  invoices but that are hidden or inactive. CSV per list. Report only.
- **Rep's own numbers** (2026-12-09, `lib/rep-sales.ts`,
  `components/rep/YourSales.tsx`): "Your sales" on the rep home page from the
  QuickBooks invoice headers for the rep's current customers: this month so
  far vs the same days last month (Los Angeles dates, short months clamped),
  last 30 days vs the 30 before, 12-month total; top 5 customers by 90 days;
  the 3 biggest risers and drops (90 days vs the 90 before), linked. "Sales,
  30 days" column on Rep activity. Says it's as of the last weekly pull and
  counts by current rep (QuickBooks keeps no rep per invoice).

### Quantity pricing and order fixes (2026-12-14 → 2026-12-15)

Tiered customers only; live since 2026-12-14 (the two Vercel switches
`CASE_BREAK_PRICING` / `ORDER_WHOLESALE_PRICING`). Details:
`docs/memory/project-case-break-pricing-20261214.md`.

- ✅ **Case price on full cases** (#443): each full case at the case price,
  leftover pieces at the buyer's piece price until another full case (36 to a
  case at $30, $1 a piece: 35 = $35, 36 = $30, 40 = $34). Cart, order charge
  and rep quote links; "Add 1 more for the case price" in the cart; "Buy a
  full case of 12: …" on the product page.
- ✅ **Wholesale on $300+ orders** (#443): an order of $300 or more at the
  buyer's own prices gets the Wholesale price on every line where it's
  cheaper; "Add $X more to get wholesale pricing on everything" under it.
- ✅ **Case price on product cards and the compare page** (#449): "Case of 12:
  $6.00/pc" under the price.
- ✅ **Case price on the rep line card and the price list** (#450).
- ✅ **QuickBooks gets case lines exactly** (#446, test #447): a case + extras
  line goes to the sales order as two lines (cases at the case price, extras
  at their price), so the total matches the quote to the cent.
- ✅ **The price actually paid, everywhere** (#448): emails, order status page,
  admin order page / print / Excel / CSV, quotes and new returns show the
  paid per-piece price (cases + extras for a case line), not the stored
  retail price; returns are valued at it.
- ✅ **Reps' order alert can't reply prices to a buyer who saw none** (#445):
  no total in the subject, a warning, replies go to sales.
- ✅ **No more midnight bounce emails** (#442): the abandoned-cart reminder
  skips test addresses and the browser e2e cleans up its test carts.

## Backlog items completed

- ✅ **Admin auth hardening** — replaced `ADMIN_PASSWORD` cookie gate with Supabase role-based auth; per-staff email/password login, `app_metadata.role` gate in middleware
- ✅ **API route refactoring** — extracted email logic to `lib/order-emails.ts`, validation to `lib/order-validation.ts`, atomic order submission via `submit_order` RPC; split large components (ExcelDropzone, BulkStockTable, QuickOrder)
- ✅ **Test suite** — Vitest configured; 33 tests across `order-rules`, `order-validation`, and `pack` modules all passing (verified 2026-07-02)

---

## Design Backlog items completed

Verified against code 2026-07-02 — see `docs/DESIGN-BRIEF.md` for original rationale.

- ✅ **5. Homepage hero / trust signals** (2026-12-08) — `components/catalog/HomeHero.tsx` on the plain landing view only: "Wholesale for stores and resellers", how quote requests work, See new arrivals / Apply for net terms / call, and four reasons (live product count, piece/pack/case, net terms, Vernon warehouse + LA store). Only claims the site already makes; years in business / customer counts wait on real figures. Compact on phones so department tiles still show on the first screen.

- ✅ **Duplicate homepage / missing footer (structural bug)** — `app/page.tsx` and `app/(catalog)/page.tsx` both resolved to `/`; only the former had the footer, phone number, and "Product Catalog 2026" tagline, so every other page on the site (product, cart, account, login, category, etc.) was missing them. Fixed: merged the richer homepage logic into `app/(catalog)/page.tsx`, deleted the stray `app/page.tsx`, extracted `components/catalog/Footer.tsx`, and now render it (plus the tagline/contact info) from the shared `app/(catalog)/layout.tsx` so it's consistent site-wide.
- ✅ **1. Typography** — wired Inter via `next/font/google` in `app/layout.tsx`; `--font-sans` now points to `--font-inter`; removed hardcoded Arial override from `globals.css`.
- ✅ **2. Loading states are blank, not skeletons** — replaced `fallback={null}` on `CategoryNav` (pill strip on mobile, sidebar list on desktop) and `CatalogControls` (checkbox + two selects) with `animate-pulse` skeletons matching each component's footprint; applied to both `(catalog)/page.tsx` and `new-arrivals/page.tsx`.
- ✅ **3. Quote-vs-checkout clarity** — promoted the quote disclaimer from a small gray caption to a blue info banner with icon on both the product detail page and cart checkout panel; clearly visible without competing with the red CTA.
