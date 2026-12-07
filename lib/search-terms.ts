import { editDistance } from '@/lib/email-typo'

// Storefront search helpers: plural-tolerant word matching and "Did you
// mean" suggestions. Pure, so the catalog page and the suggest route share
// them and tests run offline.

// A heart typed as a word ("i < you", "i <3 you", "I ♥ U"): the products say
// "I Love You". From the zero-result searches, 2026-11-10/11.
const HEART = /^(?:<3?|♥|❤️?|♡|💕|💗|💖)$/u

/** Words of a search, with chars that would break PostgREST's filter syntax stripped. */
export function searchWords(q: string | null | undefined): string[] {
  return (q ?? '')
    .trim()
    .split(/\s+/)
    .map((w) => (HEART.test(w) ? 'love' : w.replace(/[%,()]/g, '')))
    .filter(Boolean)
}

/**
 * The word plus the forms it could take in a product name. Matching is
 * substring, so "speaker" already finds "Speakers"; the variants cover the
 * other way round ("speakers" finds "Speaker") and -y/-ies ("bunny" finds
 * "Bunnies"). Every variant is OR'd, so an odd stem only ever broadens.
 */
export function searchVariants(word: string): string[] {
  const w = word.toLowerCase()
  const out = new Set([w])
  const add = (v: string) => { if (v.length >= 3) out.add(v) }
  if (/[^s]s$/.test(w) && w.length >= 4) add(w.slice(0, -1)) // speakers, cookies, cases
  if (/ies$/.test(w)) add(w.slice(0, -3) + 'y') // bunnies, squishies
  if (/(?:ss|x|z|ch|sh)es$/.test(w)) add(w.slice(0, -2)) // glasses, boxes, brushes
  if (/[^aeiou]y$/.test(w)) add(w.slice(0, -1) + 'ie') // bunny -> bunnies
  return [...out]
}

/**
 * Words customers search for that the catalog calls something else, from the
 * zero-result searches (data/synonym-candidates.mts, 2026-11-06). Each value
 * is OR'd with the word, so a synonym only ever broadens. Single words only:
 * they go into a PostgREST filter. Brand and character names (Hello Kitty,
 * Pokemon...) are deliberately absent: those aren't products we sell.
 */
export const SEARCH_SYNONYMS: Record<string, string[]> = {
  // "Stationery & Office" is a category; no product name says stationery.
  // Synonyms aren't chained, so each spelling lists the subcategories split
  // out of Stationery & Office on 2026-12-01 (Pens, Notebooks, Erasers).
  stationary: ['stationery', 'pens', 'notebook', 'eraser', 'sharpener'],
  stationery: ['pens', 'notebook', 'eraser', 'sharpener'],
  // Likewise for Toys & Novelties, Drinkware & Cups and Beauty & Personal Care.
  toy: ['squish', 'slime', 'bubble', 'fidget'],
  drinkware: ['tumbler', 'cups'],
  beauty: ['mirror'],
  journal: ['notebook'],
  diary: ['notebook'],
  memo: ['notebook'],
  notepad: ['notebook'],
  pipecleaner: ['chenille'],
  stuffed: ['plush'],
  stuff: ['plush'],
  animal: ['plush'],
  crunchy: ['crunch'],
  dubble: ['double'],
  foxtail: ['tail'],
  skincare: ['beauty'],
  skin: ['beauty'],
  facial: ['beauty'],
  makeup: ['beauty'],
  mug: ['cup'],
  // Common misspellings of squishy that "Did you mean" can't reach.
  squshi: ['squish'],
  squshy: ['squish'],
  squshie: ['squish'],
  squisy: ['squish'],
  sqishy: ['squish'],
  squishi: ['squish'],
  swuishy: ['squish'],
  swuish: ['squish'],
  // Spanish.
  papel: ['paper'],
  flor: ['flower'],
  flores: ['flower'],
  peluche: ['plush'],
  llavero: ['keychain'],
  taza: ['cup'],
  vaso: ['cup'],
  // From the Nov 6-9 searches: "papel seda" is tissue paper, "platos" plates.
  seda: ['tissue'],
  plato: ['plate'],
}

/**
 * Synonyms an admin added on /admin/zero-results (search_synonyms, migration
 * 0099; lib/search-synonyms.ts), on top of SEARCH_SYNONYMS. Same shape: a
 * single lowercase word -> the words it should also find.
 */
export type ExtraSynonyms = Readonly<Record<string, readonly string[]>>

/** The word's plural variants plus any synonyms (and their variants). */
export function searchTerms(word: string, extra?: ExtraSynonyms): string[] {
  const out = new Set<string>()
  for (const v of searchVariants(word)) {
    out.add(v)
    for (const s of [...(SEARCH_SYNONYMS[v] ?? []), ...(extra?.[v] ?? [])]) for (const sv of searchVariants(s)) out.add(sv)
  }
  return [...out]
}

/** A synonym word as stored: lowercase, trimmed, letters/digits/hyphen only, else null. */
export function normalizeSynonymWord(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const w = raw.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9-]{0,39}$/.test(w) ? w : null
}

/**
 * Validates an admin's synonym: one word, 1-10 single-word expansions that
 * differ from it. Expansions may be given as an array or a comma/space list.
 */
export function parseSynonymInput(term: unknown, expandsTo: unknown): { ok: true; term: string; expandsTo: string[] } | { ok: false; error: string } {
  const t = normalizeSynonymWord(term)
  if (!t) return { ok: false, error: 'The search word must be one word: letters, numbers or "-".' }
  const list = Array.isArray(expandsTo) ? expandsTo : typeof expandsTo === 'string' ? expandsTo.split(/[\s,]+/) : []
  const words: string[] = []
  for (const raw of list) {
    if (typeof raw === 'string' && !raw.trim()) continue
    const w = normalizeSynonymWord(raw)
    if (!w) return { ok: false, error: `"${String(raw).trim()}" isn't a single word (letters, numbers or "-").` }
    if (w !== t && !words.includes(w)) words.push(w)
  }
  if (!words.length) return { ok: false, error: 'Add at least one word it should find.' }
  if (words.length > 10) return { ok: false, error: 'At most 10 words.' }
  return { ok: true, term: t, expandsTo: words }
}

/**
 * Catalog words an admin might want a search word to find, for the "Add
 * synonym" form: the "Did you mean" correction first, then product-name words
 * sharing its first 4 letters or containing it, most common first. Only
 * suggestions; the admin picks.
 */
export function synonymCandidates(term: string, vocab: Map<string, number>, max = 6): string[] {
  const t = term.trim().toLowerCase()
  if (t.length < 3) return []
  const out: string[] = []
  const fix = closestWord(t, vocab)
  if (fix) out.push(fix)
  const stem = t.slice(0, 4)
  const rest = [...vocab]
    .filter(([w]) => w !== t && (w.startsWith(stem) || (t.length >= 4 && w.includes(t)) || (!!fix && w.startsWith(fix))))
    .sort((a, b) => b[1] - a[1])
    .map(([w]) => w)
  for (const w of rest) if (!out.includes(w) && out.length < max) out.push(w)
  return out
}

/** The words of a search that an admin synonym broadens, with what they also find. */
export function appliedSynonyms(q: string | null | undefined, extra?: ExtraSynonyms): { word: string; expandsTo: readonly string[] }[] {
  if (!extra) return []
  const out: { word: string; expandsTo: readonly string[] }[] = []
  for (const word of searchWords(q)) {
    const hit = searchVariants(word).find((v) => extra[v]?.length)
    if (hit) out.push({ word, expandsTo: extra[hit] })
  }
  return out
}

export interface SearchCategory {
  id: string
  name: string
}

/**
 * Categories whose name contains one of the word's terms as a word, so
 * "stationery" finds the "Stationery & Office" category and "supplies"
 * finds "Floral Supplies". Terms under 4 letters never match a category.
 */
export function categoryIdsFor(word: string, categories: readonly SearchCategory[], extra?: ExtraSynonyms): string[] {
  const terms = searchTerms(word, extra).filter((t) => t.length >= 4)
  if (!terms.length) return []
  return categories
    .filter((c) => c.name.toLowerCase().split(/[^a-z]+/).some((cw) => terms.some((t) => cw === t || cw === `${t}s` || (t.length >= 5 && cw.startsWith(t)))))
    .map((c) => c.id)
}

/**
 * PostgREST .or() clause: any term of the word (plurals, synonyms) in any of
 * the fields, or, when categories are given, a product in a category whose
 * name contains it.
 */
export function wordOrFilter(word: string, fields: readonly string[], categories?: readonly SearchCategory[], extra?: ExtraSynonyms): string {
  const parts = searchTerms(word, extra).flatMap((v) => fields.map((f) => `${f}.ilike.%${v}%`))
  // Category ids are plain text ids (cat-NNN); anything that could break the filter is skipped.
  const ids = categories ? categoryIdsFor(word, categories, extra).filter((id) => /^[\w-]+$/.test(id)) : []
  if (ids.length) parts.push(`category_id.in.(${ids.join(',')})`)
  return parts.join(',')
}

/** Word counts from product names, the vocabulary "Did you mean" draws on. */
export function buildVocabulary(names: Iterable<string>): Map<string, number> {
  const vocab = new Map<string, number>()
  for (const name of names) {
    for (const w of name.toLowerCase().split(/[^a-z]+/)) {
      if (w.length >= 3) vocab.set(w, (vocab.get(w) ?? 0) + 1)
    }
  }
  return vocab
}

function isKnown(word: string, vocab: Map<string, number>, extra?: ExtraSynonyms): boolean {
  // Synonyms count, so "Did you mean" never re-corrects a word a synonym already handles.
  const variants = searchTerms(word, extra)
  for (const v of vocab.keys()) if (variants.some((x) => v.includes(x))) return true
  return false
}

/**
 * Closest vocabulary word within 1 edit (2 for words of 7+ letters), most
 * common on ties. Short words and a different first letter are skipped:
 * replaying real empty searches, those gave glue -> blue, sock -> lock,
 * fairy -> dairy.
 */
export function closestWord(word: string, vocab: Map<string, number>): string | null {
  const w = word.toLowerCase()
  if (w.length < 5 || /[^a-z]/.test(w)) return null
  const max = w.length >= 7 ? 2 : 1
  let best: string | null = null
  let bestD = max + 1
  let bestN = 0
  for (const [v, n] of vocab) {
    if (v[0] !== w[0] || Math.abs(v.length - w.length) > max) continue
    const d = editDistance(w, v, max)
    if (d === 0) return null
    if (d < bestD || (d === bestD && n > bestN)) { best = v; bestD = d; bestN = n }
  }
  return bestD <= max ? best : null
}

/**
 * A corrected search ("swuishy" -> "squishy"), or null. Words already in
 * the vocabulary and SKU-like words stay as typed; null if nothing changed
 * or some word is neither known nor fixable (the suggestion would find
 * nothing either).
 */
export function suggestSearch(q: string, vocab: Map<string, number>, extra?: ExtraSynonyms): string | null {
  const words = searchWords(q)
  if (!words.length) return null
  let changed = false
  const out: string[] = []
  for (const word of words) {
    if (/\d/.test(word) || isKnown(word, vocab, extra)) { out.push(word); continue }
    const fix = closestWord(word, vocab) ?? searchVariants(word).slice(1).map((v) => closestWord(v, vocab)).find(Boolean)
    if (!fix) return null
    out.push(fix)
    changed = true
  }
  return changed ? out.join(' ') : null
}
