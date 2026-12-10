// "Possible duplicates" (/admin/duplicates): visible products whose names
// are the same once the pack spec, case, punctuation and plurals are ignored,
// under different SKUs. Pure.
//
// Scanned 2026-12-10 (data/dup-scan.mts): no two visible products share a
// barcode any more; 29 same-name groups (71 products). Some are one product
// under two SKU series (3D801229 / D751121 hammerhead sharks), others are
// variants whose names leave out the difference (9 "Crochet Flower" SKUs).
// Names one edit apart were nearly all size variants (12" vs 18"), so they
// are not matched.
//
// "Not duplicates" is an audit row (no table), keyed by the group's ids; the
// latest dismiss/reopen wins, and a group that gains a member is new again.

import { parseProductName } from '@/lib/product-naming'

export const DUP_DISMISS = 'duplicate_group_dismissed'
export const DUP_REOPEN = 'duplicate_group_reopened'

export interface DupCandidate {
  id: string
  sku: string
  name: string
}

/** Name with pack spec, case, punctuation and plural -s ignored. */
export function dupKey(name: string): string {
  return parseProductName(name)
    .base.toLowerCase()
    .replace(/[^a-z0-9"]+/g, ' ')
    .trim()
    .split(' ')
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .join(' ')
}

/** Stable id of a group: its product ids, sorted. */
export function groupId(ids: string[]): string {
  return [...ids].sort().join('+')
}

export interface DupGroup<T> {
  id: string
  key: string
  products: T[]
}

/** Groups of 2+ products sharing a dupKey, biggest first, then by name. */
export function findDuplicateGroups<T extends DupCandidate>(products: T[]): DupGroup<T>[] {
  const byKey = new Map<string, T[]>()
  for (const p of products) {
    const k = dupKey(p.name)
    if (k.length < 3) continue
    byKey.set(k, [...(byKey.get(k) ?? []), p])
  }
  return [...byKey]
    .filter(([, g]) => g.length > 1)
    .map(([key, g]) => {
      const sorted = [...g].sort((a, b) => a.sku.localeCompare(b.sku))
      return { id: groupId(sorted.map((p) => p.id)), key, products: sorted }
    })
    .sort((a, b) => b.products.length - a.products.length || a.key.localeCompare(b.key))
}

export interface DecisionRow {
  entity_id: string | null
  action: string
  created_at: string
}

/** Group ids whose latest decision is "not duplicates". */
export function dismissedGroups(rows: DecisionRow[]): Set<string> {
  const latest = new Map<string, DecisionRow>()
  for (const r of rows) {
    if (!r.entity_id || (r.action !== DUP_DISMISS && r.action !== DUP_REOPEN)) continue
    const cur = latest.get(r.entity_id)
    if (!cur || r.created_at > cur.created_at) latest.set(r.entity_id, r)
  }
  return new Set([...latest].filter(([, r]) => r.action === DUP_DISMISS).map(([id]) => id))
}

/** A group id as sent by the page: product ids joined by "+". */
export function isGroupId(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 2000 && /^[\w-]+(\+[\w-]+)+$/.test(v)
}
