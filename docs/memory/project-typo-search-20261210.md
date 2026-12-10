---
name: project-typo-search-20261210
description: 2026-12-10 typo-forgiving search (lib/search-forgive.ts): empty search shows corrected or shortened results instead; corrected typos stop being logged as zero-result, shortened ones still are; sizes as one word; data/ replay scripts run with jiti + JITI_ALIAS
type: project
---

When a storefront search (grid or dropdown) finds nothing, it now shows
results for a corrected search ("shuishy" -> squishy) or, failing that, the
search minus words that match nothing on their own ("weighted goose" ->
weighted), with a note and a "Search exactly for" link (`?exact=1`). The old
"Did you mean" link on the empty page is gone.

- **Zero-result data changed meaning.** The dropdown logs `[no_results]` when
  the typed search found nothing AND it wasn't rescued by a correction. A
  shortened search (dropped words) still logs, since the dropped word is
  demand. So counts on /admin/zero-results drop from 2026-12-10 on, and a
  before/after comparison across that date isn't like for like.
- **Sizes are one word:** "11 inch", `11"`, `11”` (phones), "11in" all become
  `11in`, which searches `11"`, `11in`, `11 in`, `11-in` (substring, so 11in
  also finds 11inch, and 1in finds 11in too). Numbers over 4 digits are never
  sizes: a quoted barcode stays a barcode. `"` in a filter value is quoted
  for PostgREST in `wordOrFilter`; verified live with `plush 12”`.
- **Never relaxed:** a dropped word with a digit (SKU, size), or when only a
  number or a 1-2 letter word would remain.
- Replay of 137 non-SKU empty searches (2026-11-11..12-10): 9 found as typed,
  23 corrected, 19 shortened, 86 still empty. 242 more were SKUs/barcodes,
  mostly hidden products (see /admin/zero-results#hidden).

**Running data/*.mts that import lib/:** lib uses the `@/` alias, so plain
node fails. `JITI_ALIAS='{"@/":"<repo>/"}' node_modules/.bin/jiti data/x.mts`
works (data/typo-search-replay2.mts).

**Why:** roadmap brainstorm item, built 2026-12-10.
**How to apply:** read zero-result trends with the logging change in mind;
re-run data/typo-search-replay2.mts after changing search rules.
