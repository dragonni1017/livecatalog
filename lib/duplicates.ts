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
  /** Why a hand-flagged group is on the list (FLAGGED_DUPLICATES). */
  reason?: string
}

// Pairs the name match can't see (different names, or a reason worth
// showing), found by eye in the 2026-12-29 photo review. A pair shows only
// while 2+ of its SKUs are on the website; once one is hidden it drops off.
export const FLAGGED_DUPLICATES: { skus: string[]; reason: string }[] = [
  { skus: ['F286606-PUR', 'F286606-Purp'], reason: 'Same product and same photo under two SKUs (Lilac vs Purple).' },
  { skus: ['F286884', 'F286886'], reason: 'Both royal blue 2.5cm ribbon; F286886 is just named "Ribbon 2.5cm".' },
  { skus: ['T641166', 'T641666'], reason: 'T641666’s photo is captioned "T641166 - 13in Rainbow".' },
]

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

/**
 * Adds the hand-flagged pairs to the name-matched groups. A pair the name
 * match already found just gains its reason; SKUs match case-insensitively.
 */
export function withFlaggedGroups<T extends DupCandidate>(
  groups: DupGroup<T>[],
  products: T[],
  flagged = FLAGGED_DUPLICATES,
): DupGroup<T>[] {
  const bySku = new Map(products.map((p) => [p.sku.trim().toUpperCase(), p]))
  const out = groups.map((g) => ({ ...g }))
  for (const f of flagged) {
    const members = [...new Set(f.skus.map((s) => bySku.get(s.toUpperCase())).filter((p): p is T => !!p))]
      .sort((a, b) => a.sku.localeCompare(b.sku))
    if (members.length < 2) continue
    const ids = new Set(members.map((p) => p.id))
    const same = out.find((g) => g.products.length === ids.size && g.products.every((p) => ids.has(p.id)))
    if (same) same.reason = f.reason
    else out.push({ id: groupId([...ids]), key: dupKey(members[0].name), products: members, reason: f.reason })
  }
  return out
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
