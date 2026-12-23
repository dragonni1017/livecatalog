// Storefront search helpers: plural-tolerant word matching and "Did you
// mean" suggestions. Pure, so the catalog page and the suggest route share
// them and tests run offline.

// A heart typed as a word ("i < you", "i <3 you", "I ♥ U"): the products say
// "I Love You". From the zero-result searches, 2026-11-10/11.
const HEART = /^(?:<3?|♥|❤️?|♡|💕|💗|💖)$/u

// A label pasted in front of a code ("sku: s121033", "item no: p273811-60cm"),
// or the empty-results heading copied back into the box.
const LABEL = /^\s*(?:(?:sku|upc|barcode)\s*[:#]|item\s*(?:no\.?|number|#)\s*:?|0 products for)\s*/i

// Size units as product names write them, to one spelling: "11 inch",
// "11-inch", '11"' and "11in" are all "11in". From the size formats in
// visible product names (2026-12-10): 248 use 12", 55 "12inch", 91 "12cm".
const UNITS: Record<string, string> = {
  '"': 'in', "''": 'in', in: 'in', inch: 'in', inches: 'in',
  oz: 'oz', ounce: 'oz', ounces: 'oz',
  cm: 'cm', mm: 'mm',
  yd: 'yd', yds: 'yd', yard: 'yd', yards: 'yd',
  ft: 'ft', feet: 'ft', foot: 'ft',
}
// Up to 4 digits: a barcode in quotes ("737879106143") is not a size.
// Phones type 11” for inches, so the closing curly quote counts as one.
const NUMBER = /^\d{1,4}(?:\.\d+)?$/
const SIZE = /^(\d{1,4}(?:\.\d+)?)-?("|''|inch(?:es)?|in|ounces?|oz|cm|mm|yards?|yds?|yd|feet|foot|ft)$/i

/** A word cleaned of stray punctuation ("p;" "fan." "[p" "“123”"); '' if nothing is left. */
function cleanWord(w: string): string {
  if (HEART.test(w)) return 'love'
  return w
    .replace(/[%,()]/g, '') // would break PostgREST's filter syntax
    .replace(/[“”„]/g, '"')
    .replace(/[;[\]{}\\`<>!?|]/g, '')
    .replace(/^["'.:#*~^=+_]+/, '')
    .replace(/(?<!\d)["']+$|[.:#*~^=+_]+$/g, '')
}

/**
 * Words of a search: label prefix and stray punctuation dropped, a number
 * and its unit joined into one size word ("11 inch" -> "11in").
 */
export function searchWords(q: string | null | undefined): string[] {
  const raw = (q ?? '').replace(LABEL, '').trim().split(/\s+/).map(cleanWord).filter(Boolean)
  const out: string[] = []
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i]
    const unit = raw[i + 1] ? UNITS[raw[i + 1].toLowerCase()] : undefined
    if (NUMBER.test(w) && unit) {
      out.push(`${w}${unit}`)
      i++
      continue
    }
    const m = SIZE.exec(w)
    // Not a size: a quote left after digits was just a quote.
    const word = m ? `${m[1]}${UNITS[m[2].toLowerCase()]}` : w.replace(/["']+$/, '')
    if (word) out.push(word)
  }
  return out
}

/** The ways a size word ("11in") is written in product names. */
function sizeForms(word: string): string[] | null {
  const m = /^(\d+(?:\.\d+)?)(in|oz|cm|mm|yd|ft)$/.exec(word)
  if (!m) return null
  const [, n, u] = m
  // Substring matching: "11in" also finds "11inch", "11 in" finds "11 inch".
  const forms: Record<string, string[]> = {
    in: [`${n}"`, `${n}in`, `${n} in`, `${n}-in`],
    oz: [`${n}oz`, `${n} oz`],
    cm: [`${n}cm`, `${n} cm`],
    mm: [`${n}mm`, `${n} mm`],
    yd: [`${n}yd`, `${n} yd`, `${n}yard`, `${n} yard`],
    ft: [`${n}ft`, `${n} ft`, `${n}feet`, `${n} feet`],
  }
  return forms[u]
}

/**
 * The word plus the forms it could take in a product name. Matching is
 * substring, so "speaker" already finds "Speakers"; the variants cover the
 * other way round ("speakers" finds "Speaker") and -y/-ies ("bunny" finds
 * "Bunnies"). Every variant is OR'd, so an odd stem only ever broadens.
 */
export function searchVariants(word: string): string[] {
  const w = word.toLowerCase()
  const sizes = sizeForms(w)
  if (sizes) return sizes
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
/**
 * Product fields a storefront search looks in: the catalog grid and the
 * search dropdown use the same list, so the dropdown never says "nothing"
 * when pressing Enter would show products. (Until 2026-12-23 the dropdown
 * skipped descriptions: "christmas headband" was empty in the dropdown and 3
 * products on the grid, and logged as a zero-result search.)
 */
export const SEARCH_FIELDS = ['name', 'description', 'sku', 'barcode'] as const

export function wordOrFilter(word: string, fields: readonly string[], categories?: readonly SearchCategory[], extra?: ExtraSynonyms): string {
  // A size form like 11" carries a double quote: PostgREST reads that value
  // only inside double quotes, with the quote backslash-escaped.
  const val = (v: string) => (/["\\]/.test(v) ? `"%${v.replace(/["\\]/g, '\\$&')}%"` : `%${v}%`)
  const parts = searchTerms(word, extra).flatMap((v) => fields.map((f) => `${f}.ilike.${val(v)}`))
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
 * Edits between two words, where two swapped neighbouring letters
 * ("hoilday" -> "holiday") count as one edit. Stops early past `max`. Pure.
 */
export function typoDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2][j - 2] + 1)
      d[i][j] = v
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
  }
  return d[a.length][b.length]
}

/**
 * Closest vocabulary word within 1 edit (2 for words of 7+ letters; swapped
 * letters count as one), most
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
    const d = typoDistance(w, v, max)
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
