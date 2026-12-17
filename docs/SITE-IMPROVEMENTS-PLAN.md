# Site improvements plan (2026-12-16)

Plans for the fixes found in the 2026-12-16 site review. Each is its own PR,
in this order. Nothing here needs a migration or a Vercel env var.

| # | Plan | Size | Upkeep after |
|---|---|---|---|
| 1 | Security headers | ~1 hour | **skipped** (owner, 2026-12-16) |
| 2 | Sitemap, robots, page titles | ~1 hour | **done** 2026-12-16 |
| 3 | Product pages served from cache | 1-2 hours | **done** 2026-12-16 (#464) |
| 4 | Fewer database reads on the home/search page | ~half a day | **done** 2026-12-16 |

---

## 1. Security headers

**Skipped by the owner 2026-12-16.** Kept for reference.

**Found:** lyusa.app sends only `Strict-Transport-Security` (HTTPS only). No
frame protection, so another site can load lyusa.app inside an invisible
iframe and trick a signed-in person (an admin included) into clicking its
buttons ("clickjacking").

**Checked:** no page uses an iframe, embeds another site, or needs to be
embedded. The only inline script is the product JSON-LD block.

**Change:** `headers()` in `next.config.ts`, every path:

| Header | Value | Why |
|---|---|---|
| `X-Frame-Options` | `DENY` | no framing (older browsers) |
| `Content-Security-Policy` | `frame-ancestors 'none'` | no framing (current browsers) |
| `X-Content-Type-Options` | `nosniff` | files are only read as what they say they are |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | other sites see lyusa.app, not full page addresses (order and quote links carry references and tokens) |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` | turn off what the site never uses |

A full Content-Security-Policy (which scripts, images and connections are
allowed) is NOT part of this: it must list Supabase, Cloudinary, Erply's CDN
and Next's own inline scripts, and a missed entry breaks pages silently.
If wanted later, ship it as `Content-Security-Policy-Report-Only` first.

**Test:** unit test that `next.config.ts` headers include the five; after
deploy, `curl -I https://lyusa.app/` and `/admin/login` show them; the
browser suite still passes (nothing on the site breaks on `DENY`).

**If ly-usa.com ever embeds the catalog:** swap `DENY` / `'none'` for
`frame-ancestors https://ly-usa.com`.

---

## 2. Sitemap, robots, page titles

**Done 2026-12-16** (`lib/catalog-metadata.ts`, `lib/sitemap-entries.ts`,
`app/robots.ts`, tests in `tests/seo-metadata.test.ts`). As planned, except:
a category with no visible product is left out of the sitemap, and the
category date uses `product_categories` (second categories count).

**Found (the sitemap is mostly fine):** home, 53 categories as
`/?category=<slug>` (the real address: `/category/<slug>` forwards there),
2,429 visible products, hourly refresh. Gaps:

- `/new-arrivals` and `/best-sellers` are not listed.
- Categories carry no `lastModified`.
- `robots.ts` blocks `/admin` and `/api` but not `/rep`, `/cart`,
  `/account`, `/my-orders`, `/saved-orders`, `/order/`, `/quote/` (all
  sign-in or per-person pages; nothing for a search engine).
- Only 7 page types set their own title/description (`generateMetadata` or
  `metadata`): product, collection, compare, quick order, quote, enter,
  root. Categories, searches, New arrivals and Best sellers all show the
  site-wide default, so search results show the same title for all of them.

**Change:**

1. `app/sitemap.ts`: add `/new-arrivals` (daily) and `/best-sellers`
   (weekly); category `lastModified` = newest `updated_at` of its products
   (one extra query, already paged).
2. `app/robots.ts`: disallow the per-person paths above.
3. `generateMetadata` on the home page: category view ->
   "<Category> | L&Y USA" with the department in the description; search ->
   `Search: <q>` plus `robots: noindex` (search result pages shouldn't be
   indexed); New arrivals / Best sellers -> static `metadata`.
4. Canonical link on the category view (`/?category=<slug>`, without page /
   sort / filter params) so page 2, sort orders and filters don't count as
   separate pages.

**Test:** unit tests for the sitemap entries and robots rules; render test
for the category title and the search `noindex`; after deploy, fetch
`/sitemap.xml` and `/robots.txt` and one category page's `<title>`.

---

## 3. Product pages served from cache

**Found:** `app/(catalog)/product/[id]/page.tsx` sets `revalidate = 600`
(10-minute cache), but live responses say `Cache-Control: private,
no-store` and `X-Vercel-Cache: MISS` every time. No `Set-Cookie` on the
response, so it isn't the cookie rule: something rendered on every catalog
page makes the route dynamic, which silently cancels `revalidate`. Every
product view runs the page and its Supabase queries from scratch.

**Suspects, in order:** `showAllProducts()` in the catalog layout
(`draftMode()`, then `getSessionUser()` when admin view is on), anything in
`app/layout.tsx` / `app/(catalog)/layout.tsx` reading cookies or headers,
and client components using `useSearchParams` outside a `<Suspense>`.

**Steps:**

1. `next build` (not while `next dev` is running: same `.next` folder) and
   read the route table: `/product/[id]` should be `●` (ISR), and shows `ƒ`
   (dynamic) today. Find the caller with the build's dynamic-usage output /
   bisecting the layout.
2. Move the per-person part out of the shared render: the admin "show all"
   check becomes a small client component or a separate dynamic branch, so
   the product page itself stays static. Admin preview keeps working
   (draft mode already bypasses the cache).
3. Confirm the page HTML holds **no per-person data** before turning it on:
   prices are fetched per user after load (`GatedPrice`, `/api/cart/reprice`)
   and the price columns are locked away from the public key (0095), so a
   cached page can't leak one customer's prices to another. Check the
   header/account area renders client-side too.
4. `generateStaticParams` returning `[]` so pages are built on first visit,
   not all 2,429 at build time (builds are most of the Vercel bill).

**Test:** build table shows `●` for `/product/[id]`; after deploy, a second
request for the same product shows `X-Vercel-Cache: HIT`; signed-in
customer, rep and admin still see their own prices and the admin bar
(browser suite); a hidden product still 404s for guests.

**Trade-off:** stock and photos on a product page can be up to 10 minutes
old (the code already accepted this). A product hidden by an admin can stay
reachable by direct link for up to 10 minutes unless hiding also calls
`revalidatePath('/product/<id>')`, which this plan adds to the hide/show
actions.

---

## 4. Fewer database reads on the home/search page

**Done 2026-12-16** (`lib/shared-cache.ts`, `unstable_cache`: `'use cache'` needs the
app-wide `cacheComponents` switch). Cached: display settings (1 h, expired at
once by the admin save: proven in a production build), price tiers (1 h),
the category list (1 h), category counts (10 min, behind the per-instance
copy). A failed read is never cached. Collections left alone (none live).
Category / tier changes are script- or SQL-only, so they wait out the hour.

**Found:** the home page is `force-dynamic` on purpose: every search,
filter, sort and page number is a different page, so caching the whole page
doesn't fit. The heaviest shared loaders already keep a 10-minute copy per
server (`loadCategoryCounts`, `loadSearchVocabulary`), but those copies are
lost on every cold start and each server instance builds its own.
`getDisplaySettings` is only per-request (`React.cache`), so it queries on
every page view, and categories, collections, department photos, synonyms
and price tiers are re-read on every view too.

**Change:** cache the rarely-changing loaders across requests and
instances with Next's data cache (`unstable_cache` or `'use cache'` +
`cacheLife`, whichever the installed Next 16.5 recommends; check
`node_modules/next/dist/docs/` first), tagged so admin edits show at once:

| Loader | Cache | Cleared by |
|---|---|---|
| categories list | 1 hour | category edits / merges (`revalidateTag('categories')`) |
| category counts | 10 min | product hide/show, nightly sync |
| display settings | 1 hour | `/admin/display-settings` save |
| price tiers | 1 hour | tier edits |
| collections, collection strip | 10 min | `/admin/collections` save |
| department photos, synonyms, search vocabulary | 1 hour | nightly sync |

The search itself (the product query) stays live.

**Watch:** a cached function can't read cookies or headers (Next errors
with `next-request-in-use-cache`, sometimes only at runtime, not at build);
loaders that use the secret-key client are fine, it doesn't read the
request.

**Test:** unit tests that each admin save calls its `revalidateTag`; live:
change a display setting and see it on the home page at once; compare the
home page's server time before/after.

---

## Not in these plans (from the same review, decided separately)

- Auto-skip new QuickBooks items with no sales in 12 months, nightly blank
  barcode fill from QuickBooks, a "Waiting for a price" list with download,
  one "Needs attention" admin page, a banner when a nightly job is late,
  photo matching in the admin. See the maintenance list discussed
  2026-12-16; each would be its own plan.
