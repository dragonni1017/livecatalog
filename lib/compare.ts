// Side-by-side product comparison: the visitor's picks are kept in their own
// browser (localStorage), product ids only, never sent anywhere except as the
// /compare?ids= link. The page reads the products fresh, so a price or stock
// shown there is never a stale copy.

import { unitsOffered, type UnitSizes } from '@/lib/order-units'

export const COMPARE_KEY = 'compare_v1'
export const COMPARE_MAX = 4
// The browser's 'storage' event only reaches OTHER tabs; this tells buttons
// on the same page that the list changed.
export const COMPARE_CHANGED_EVENT = 'compare-changed'

// Product ids are short codes like prod-00123; anything else is dropped, so a
// hand-edited link can't put odd text into the database filter.
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/

function clean(ids: unknown[]): string[] {
  const out: string[] = []
  for (const id of ids) {
    if (typeof id !== 'string' || !ID_RE.test(id) || out.includes(id)) continue
    out.push(id)
    if (out.length === COMPARE_MAX) break
  }
  return out
}

/** Parse a stored value; [] for anything that isn't a list of ids. Pure. */
export function parseCompare(stored: string | null): string[] {
  try {
    const raw = JSON.parse(stored ?? '[]')
    return Array.isArray(raw) ? clean(raw) : []
  } catch {
    return []
  }
}

/** The ?ids= value of /compare ("a,b,c"): valid ids, no repeats, at most COMPARE_MAX. Pure. */
export function parseIdsParam(param: string | string[] | undefined): string[] {
  const s = Array.isArray(param) ? param.join(',') : (param ?? '')
  return clean(s.split(','))
}

export function compareHref(ids: string[]): string {
  return `/compare?ids=${clean(ids).join(',')}`
}

/** Adds or removes one product. A full list stays as it is (`full: true`). Pure. */
export function toggleId(list: string[], id: string): { list: string[]; full: boolean } {
  if (list.includes(id)) return { list: list.filter((x) => x !== id), full: false }
  if (list.length >= COMPARE_MAX) return { list, full: true }
  return { list: clean([...list, id]), full: false }
}

/** "Piece", "Pack of 12", "Case of 120": the units a product can be ordered in. Pure. */
export function orderOptions(sizes: UnitSizes): string[] {
  return unitsOffered(sizes).map((u) => (u === 'pc' ? 'Piece' : `${u === 'pack' ? 'Pack' : 'Case'} of ${sizes[u]}`))
}

/** What's stored, or [] when storage is unavailable. */
export function readCompare(): string[] {
  try {
    return parseCompare(localStorage.getItem(COMPARE_KEY))
  } catch {
    return []
  }
}

export function saveCompare(list: string[]): void {
  try {
    localStorage.setItem(COMPARE_KEY, JSON.stringify(clean(list)))
    window.dispatchEvent(new Event(COMPARE_CHANGED_EVENT))
  } catch {
    // Private mode / storage blocked: the link still works, the list just isn't kept.
  }
}
