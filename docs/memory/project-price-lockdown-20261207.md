---
name: project-price-lockdown-20261207
description: 2026-12-07: products read only via the secret key; migration 0095 takes price columns from anon/authenticated (column grants) — NEW products columns are not public until granted
type: project
---

Prices were readable by anyone through `/rest/v1/products?select=price_cents`
with the publishable key (products has a public RLS read policy). Fixed in two
parts:
- **Code:** every `products` read now goes through `getAdminClient()` (catalog
  pages, sitemap, category counts, department tiles, search vocabulary, lookup,
  admin price list). The anon `supabase` client only reads `categories`,
  `product_categories` and `display_settings`. `tests/no-anon-price-reads.test.ts`
  fails CI if anon/browser code reads `products` again.
- **Migration 0095:** revokes table-level SELECT on `products` from anon and
  authenticated, then grants SELECT on every column except `price_cents`,
  `case_price_cents`, `held_price_cents`, `volume_tiers`. Rollback is in its header.
  Check with `node scripts/check-price-lockdown.mjs` (read-only).

**Why:** "Show prices only to approved customers" (0093) hid prices on the site
but not from the public API.
**How to apply:** a column added to `products` after 0095 is NOT readable with
the public key until it gets `grant select (col) on products to anon,
authenticated` (loop roles over pg_roles). The site never needs it (secret key),
so this only matters for an outside reader. `select=*` with the public key now
fails by design. Don't move product reads back to the anon client.
