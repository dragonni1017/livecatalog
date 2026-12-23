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
// 3. Narrowed (2026-12-23): every word finds something on its own but never
//    together ("christmas headband": no name has both). Drop one word, else
//    keep one, choosing what finds the FEWEST products (the most specific:
//    the 4 headbands, not every Christmas item). Same code/size rule. 62 of
//    756 empty searches in 60 days were like this; until then they ended empty
//    on purpose ("squishy ribbon" -> nothing).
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
/** How many products a search finds (only used to pick the narrowest option). */
export type Counts = (q: string) => Promise<number>

const MAX_WORDS = 6

export async function forgiveSearch(
  q: string,
  vocab: Map<string, number> | null,
  extra: ExtraSynonyms | undefined,
  finds: Finds,
  counts?: Counts,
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
  const allowed = (drop: string[], keep: string[]) => !drop.some((w) => /\d/.test(w)) && keep.some((w) => /[a-z]{3}/i.test(w))
  if (dropped.length) {
    if (!allowed(dropped, kept)) return null
    const rest = kept.join(' ')
    return (await finds(rest)) ? { q: rest, kind: 'relaxed', dropped } : null
  }
  return narrow(kept, finds, counts, allowed)
}

/**
 * Every word finds something alone, never together: drop one word (keep the
 * rest in order), else keep a single word; of the options that find
 * something, the one that finds the fewest products. Without `counts`, the
 * last option wins (the last word is usually the thing: "christmas headband").
 */
async function narrow(words: string[], finds: Finds, counts: Counts | undefined, allowed: (drop: string[], keep: string[]) => boolean): Promise<ForgivenSearch | null> {
  for (const size of [words.length - 1, 1]) {
    if (size < 1) continue
    const options: { keep: string[]; drop: string[] }[] = size === words.length - 1
      // Reversed: on a tie the option dropping the FIRST word (keeping the last) wins.
      ? words.map((w, i) => ({ keep: words.filter((_, j) => j !== i), drop: [w] })).reverse()
      : words.map((w) => ({ keep: [w], drop: words.filter((x) => x !== w) }))
    let best: { keep: string[]; drop: string[]; n: number } | null = null
    for (const o of options) {
      if (!allowed(o.drop, o.keep)) continue
      const q = o.keep.join(' ')
      if (!(await finds(q))) continue
      const n = counts ? await counts(q) : 0
      if (!best || n <= best.n) best = { ...o, n }
    }
    if (best) return { q: best.keep.join(' '), kind: 'relaxed', dropped: best.drop }
    if (words.length === 2) break // one word dropped = one word kept: nothing else to try
  }
  return null
}
