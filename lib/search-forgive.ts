// What to search for instead when a storefront search finds nothing, so a
// typo or one unknown word doesn't end in an empty page. Used by the catalog
// grid and the search dropdown (/api/products/suggest), only after the
// search as typed came back empty.
//
// 1. Corrected: every unknown word fixed from product-name words
//    ("shuishy" -> "squishy"), if that finds something.
// 2. Relaxed: words that find nothing on their own are dropped ("weighted
//    goose" -> "weighted"), if a real word is left, the rest finds something
//    together, and no dropped word is a code or size.
//
// Replaying the 137 non-SKU empty searches from 2026-11-11 to 12-10
// (data/typo-search-replay2.mts): 9 now found as typed (labels, stray
// punctuation, sizes), 23 corrected, 19 relaxed (2026-12-10).

import { searchWords, suggestSearch, type ExtraSynonyms } from '@/lib/search-terms'

export interface ForgivenSearch {
  q: string
  kind: 'corrected' | 'relaxed'
  /** Typed words left out (relaxed only). */
  dropped: string[]
}

/** Whether a search finds at least one product. */
export type Finds = (q: string) => Promise<boolean>

const MAX_WORDS = 6

export async function forgiveSearch(
  q: string,
  vocab: Map<string, number> | null,
  extra: ExtraSynonyms | undefined,
  finds: Finds,
): Promise<ForgivenSearch | null> {
  const words = searchWords(q)
  if (!words.length || words.length > MAX_WORDS) return null

  const fixed = vocab ? suggestSearch(q, vocab, extra) : null
  if (fixed && (await finds(fixed))) return { q: fixed, kind: 'corrected', dropped: [] }

  if (words.length < 2) return null
  // Each word on its own, corrected when it can be.
  const kept: string[] = []
  const dropped: string[] = []
  for (const w of words) {
    if (await finds(w)) {
      kept.push(w)
      continue
    }
    const fix = vocab ? suggestSearch(w, vocab, extra) : null
    if (fix && (await finds(fix))) kept.push(fix)
    else dropped.push(w)
  }
  // A dropped SKU or size means they wanted that exact item, and the rest
  // must still say something (not just "30" or "a").
  if (!dropped.length || dropped.some((w) => /\d/.test(w)) || !kept.some((w) => /[a-z]{3}/i.test(w))) return null
  const rest = kept.join(' ')
  return (await finds(rest)) ? { q: rest, kind: 'relaxed', dropped } : null
}
