// "More in this category" on the product page. Pure.
//
// It used to show the first 6 of the category alphabetically, so every Plush
// page showed the same six (4 of them out of stock, 2026-11-06). Now:
// similar names first (shared words in the description part of the name),
// then in stock, then with a photo; ties are broken by a hash of the two
// ids, so different products show different picks but a page is stable.

import { parseProductName } from './product-naming.ts'

export interface RelatedCandidate {
  id: string
  name: string
  stock_qty: number | null
  image_url: string | null
}

// Words too common in names to say two products are alike.
const STOP = new Set([
  'with', 'and', 'the', 'for', 'set', 'pcs', 'pack', 'assorted', 'color', 'colors', 'colour', 'mixed', 'mix', 'new',
  'small', 'medium', 'large', 'mini', 'big', 'jumbo', 'inch', 'style', 'design', 'piece', 'pieces', 'item',
])

/** Meaningful lowercase words of a product name, pack spec and sizes left out. */
export function nameWords(name: string): Set<string> {
  const base = parseProductName(name).base.toLowerCase()
  return new Set(base.split(/[^a-z]+/).filter((w) => w.length >= 3 && !STOP.has(w)).map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w)))
}

function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

export function rankRelated<T extends RelatedCandidate>(product: RelatedCandidate, candidates: T[], n = 6): T[] {
  const mine = nameWords(product.name)
  return candidates
    .filter((c) => c.id !== product.id)
    .map((c) => {
      let shared = 0
      for (const w of nameWords(c.name)) if (mine.has(w)) shared++
      // In stock outweighs one shared word, so a near-identical product that's
      // out of stock doesn't push out a close one a customer can order today.
      const score = Math.min(shared, 3) * 3 + ((c.stock_qty ?? 0) > 0 ? 4 : 0) + ((c.image_url ?? '').trim() ? 1 : 0)
      return { c, score, tie: hash(product.id + c.id) }
    })
    .sort((a, b) => b.score - a.score || a.tie - b.tie)
    .slice(0, n)
    .map((x) => x.c)
}

/**
 * The size in a name (`Dragon 12" - 12/pk` -> 12in, "Tumbler 40oz" -> 40oz),
 * one spelling per unit, or null.
 */
export function sizeKey(name: string): string | null {
  const m = /(\d{1,4}(?:\.\d+)?)\s?(?:-\s?)?("|''|inch(?:es)?\b|in\b|oz\b|cm\b|mm\b)/i.exec(parseProductName(name).base)
  if (!m) return null
  const unit = m[2].toLowerCase()
  return `${m[1]}${unit === '"' || unit === "''" || unit.startsWith('in') ? 'in' : unit}`
}

/**
 * "In stock and similar" on a sold-out product page: in-stock candidates that
 * share a name word or the same size, most shared words first, then same
 * size, then with a photo. Empty when nothing is close; the page's "More in
 * this category" still follows. Pure.
 */
export function rankAlternatives<T extends RelatedCandidate>(product: RelatedCandidate, candidates: T[], n = 4): T[] {
  const mine = nameWords(product.name)
  const size = sizeKey(product.name)
  return candidates
    .filter((c) => c.id !== product.id && (c.stock_qty ?? 0) > 0)
    .map((c) => {
      let shared = 0
      for (const w of nameWords(c.name)) if (mine.has(w)) shared++
      const sameSize = !!size && sizeKey(c.name) === size
      return { c, shared, sameSize, photo: !!(c.image_url ?? '').trim(), tie: hash(product.id + c.id) }
    })
    .filter((x) => x.shared > 0 || x.sameSize)
    .sort((a, b) => b.shared - a.shared || Number(b.sameSize) - Number(a.sameSize) || Number(b.photo) - Number(a.photo) || a.tie - b.tie)
    .slice(0, n)
    .map((x) => x.c)
}
