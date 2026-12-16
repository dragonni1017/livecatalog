// QuickBooks changes review (/admin/quickbooks-changes, migration 0085).
//
// Each Web Connector item pull (app/api/qbwc/route.ts) is compared with what
// qb_item_directory already holds BEFORE the upsert overwrites it, and every
// difference becomes a review row: the sales (case) price changed, the
// description changed, a new item appeared, or an item was made inactive.
// Approving a price change writes Erply (tier price lists, then retail) and
// the catalog, from the case price (lib/order-rules.ts). The other kinds are
// marked reviewed; nothing is written for them yet.
//
// Pure helpers here; the route does the writes.

import { caseTierUnitCents, retailFromCaseCents } from '@/lib/order-rules'

export type QbChangeKind = 'price' | 'description' | 'new_item' | 'inactive'
export type QbChangeStatus = 'pending' | 'approved' | 'skipped' | 'flagged'
export type QbChangeAction = 'approve' | 'skip' | 'flag' | 'reopen'

export interface StoredQbItem {
  qb_item_list_id: string
  sku: string
  sales_desc: string | null
  sales_price: number | string | null
  is_active: boolean | null
}

export interface PulledQbItem {
  listId: string
  sku: string
  salesDesc?: string
  salesPrice?: number
  isActive?: boolean
  /** QuickBooks TimeCreated (lib/qb-autoskip.ts uses it for new items). */
  timeCreated?: string
}

export interface QbChange {
  qb_item_list_id: string
  sku: string
  kind: QbChangeKind
  old_value: string | null
  new_value: string | null
  /** For price changes: the QuickBooks sales price in cents (the case price). */
  old_case_cents: number | null
  new_case_cents: number | null
}

const cents = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Math.round(Number(v) * 100)
  return Number.isFinite(n) ? n : null
}
const text = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim()

/**
 * What changed between the stored rows and a pulled page. `known` = the
 * stored rows for these list ids. An item with no stored row is new, unless
 * the directory was empty (the very first pull would flag every item).
 */
export function diffQbItems(known: StoredQbItem[], pulled: PulledQbItem[], directoryWasEmpty: boolean): QbChange[] {
  const byId = new Map(known.map((k) => [k.qb_item_list_id, k]))
  const out: QbChange[] = []
  const seen = new Set<string>()
  for (const p of pulled) {
    if (seen.has(p.listId)) continue
    seen.add(p.listId)
    const k = byId.get(p.listId)
    const base = { qb_item_list_id: p.listId, sku: p.sku, old_case_cents: null, new_case_cents: null }
    if (!k) {
      // A new item that's already inactive isn't worth a look.
      if (!directoryWasEmpty && p.isActive !== false) {
        out.push({ ...base, kind: 'new_item', old_value: null, new_value: text(p.salesDesc) || p.sku, new_case_cents: cents(p.salesPrice) })
      }
      continue
    }
    const was = cents(k.sales_price)
    const now = cents(p.salesPrice)
    if (was !== now && now !== null) {
      out.push({ ...base, kind: 'price', old_value: was === null ? null : (was / 100).toFixed(2), new_value: (now / 100).toFixed(2), old_case_cents: was, new_case_cents: now })
    }
    if (text(k.sales_desc) !== text(p.salesDesc) && text(p.salesDesc)) {
      out.push({ ...base, kind: 'description', old_value: text(k.sales_desc) || null, new_value: text(p.salesDesc) })
    }
    if (k.is_active !== false && p.isActive === false) {
      out.push({ ...base, kind: 'inactive', old_value: 'active', new_value: 'inactive' })
    }
  }
  return out
}

/** The prices a case price sets (cents). Multipliers from price_tiers.case_multiplier. */
export function pricesFromCase(caseCents: number, multipliers: Record<string, number>): { retail: number; tiers: Record<string, number> } {
  return {
    retail: retailFromCaseCents(caseCents),
    tiers: Object.fromEntries(Object.entries(multipliers).map(([code, m]) => [code, caseTierUnitCents(caseCents, m)])),
  }
}

/** Should the Web Connector start an item pull on its own? Once a day. */
export function shouldAutoRequestItemPull(
  state: { status: string | null; requested_at: string | null; completed_at: string | null } | null,
  now: Date,
  hours = 20,
): boolean {
  if (!state) return false
  if (state.status === 'requested' || state.status === 'in_progress') return false
  const last = Math.max(Date.parse(state.requested_at ?? '') || 0, Date.parse(state.completed_at ?? '') || 0)
  return now.getTime() - last >= hours * 3600_000
}

export function parseChangeBody(body: unknown): { id: string; action: QbChangeAction; note: string } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>
  const id = typeof b.id === 'string' ? b.id : ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { error: 'Missing or bad id.' }
  const action = b.action
  if (action !== 'approve' && action !== 'skip' && action !== 'flag' && action !== 'reopen') return { error: 'Unknown action.' }
  const note = typeof b.note === 'string' ? b.note.trim().slice(0, 500) : ''
  if (action === 'flag' && !note) return { error: 'Add a note to flag it.' }
  return { id, action, note }
}
