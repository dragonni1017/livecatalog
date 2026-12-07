---
name: feedback-accessibility-checks-20261204
description: 2026-12-04: a11y blind spots — axe only sees rendered state (empty cart hid the form), jsx-a11y misses labels with variable text, display:none file inputs are mouse-only; admin (49 pages) scanned + fixed to 0, 2026-12-07
type: feedback
---

Three ways accessibility bugs slipped past checks that "passed":

1. **axe only scans what is rendered.** The catalog scan (#355) showed 0
   violations, but it loaded an empty cart, so the checkout form never rendered.
   With an item in the cart, production had 12 critical issues (#358). Scan
   pages in their *filled* state: cart with items, dialogs open, edit rows active.
2. **`jsx-a11y/label-has-associated-control` (on in CI since #359) can't see a
   label whose text is a variable** (`<label>{label}</label><input/>`), which is
   exactly the cart's shared `Field`. Shared input components need a render test;
   `tests/checkout-field.test.tsx` has a reusable `unlabeledControls(html)`.
3. **A `<label>` wrapping a `className="hidden"` file input looks like a button
   but is mouse-only**, because display:none leaves the tab order. Use `sr-only` on
   the input and `focus-within:ring-*` on the label (fixed in 6 places, #359).

**Why:** each check reported clean while real users (screen reader, keyboard)
couldn't use the form.
**How to apply:** for UI changes, scan the filled state, add a render test for
shared form components, and never hide a file input with `hidden`.

**Admin scanned and fixed 2026-12-07** (all 49 pages, signed in): ~13,000
elements / 7 rules -> ~1,100 (#378, #379) -> 10 (#380) -> 0 (#381). How it's
run: build + `npx next start -p 3456`, then `%TEMP%/mobile-check/admin-a11y.mjs`
opens a visible Chrome, the USER signs in (never a throwaway admin: full
order/QuickBooks powers), and it only loads pages. Add new admin routes to
its PAGES list. What the big counts really were:
4. **One class repeated per row.** `text-gray-400` on white and white text on
   `bg-green-600` (every Approve button on 500-row review pages) made up ~90%.
   Small coloured text on white needs the -700 shade (green/amber), gray-500
   minimum on white, gray-600 on gray-100.
5. **No admin layout = no `<main>`** on every page; `app/admin/layout.tsx` fixed all.
6. **Placeholder is not a name.** axe accepts it, but it vanishes once you
   type; give inputs aria-label/labels (price Min/Max, back-in-stock email).
7. **aria-label must start with the visible text** ("Add synonym for X", not
   "Add a synonym for X") or voice users can't say it.
8. **The quick "unnamed control" grep lies** when an arrow function (`=>`)
   precedes the aria-label; `%TEMP%/mobile-check/unnamed-precise.mjs` tracks
   braces and found 0 left. tests/admin-form-labels.test.tsx renders 30+ admin
   forms (openers clicked) to keep them named.

Rep pages were scanned and fixed 2026-12-04 (0 violations): signed-in pages can
be checked without the user by reusing scripts/e2e-live.mjs's throwaway
`e2etest-*@example.com` users and putting their session cookies into Chrome
(now `E2E_LIVE=1 npm run test:e2e:browser`, scripts/e2e-browser.mjs; customer header/cart/sign-out and
rep tier switcher all pass on lyusa.app). Deliberately NOT done for admin:
a throwaway admin login has full order/QuickBooks powers.
