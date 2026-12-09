// Manager approval for rep custom prices (migration 0112).
//
// A rep's hand price on a line ("Custom price for this order",
// app/api/orders/route.ts) holds the order: an admin has to approve the
// prices on /admin/orders/[id] before it can be marked Converted (which
// queues it for QuickBooks, app/admin/api/orders) or ticked "entered in
// QuickBooks". Orders without a hand price are never held.
//
// Fails open only before the migration: with the columns missing, every
// order reads as not held, exactly as before 0112.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export interface CustomPriceLine {
  sku: string
  name: string
  qty: number
  unit_price_cents: number
  /** What the line would have cost per piece before the rep's price. */
  list_unit_price_cents: number
}

export interface HoldState {
  held: boolean
  needsApproval: boolean
  lines: CustomPriceLine[]
  approvedAt: string | null
  approvedBy: string | null
}

export const NOT_HELD: HoldState = { held: false, needsApproval: false, lines: [], approvedAt: null, approvedBy: null }

export const HELD_MESSAGE = 'This order has rep custom prices waiting for manager approval. Approve them on this page first.'

const COLS = 'needs_manager_approval, manager_custom_prices, manager_approved_at, manager_approved_by'

/** Pure: the hold state from an order row (any shape; missing columns = not held). */
export function holdFromRow(row: Record<string, unknown> | null | undefined): HoldState {
  if (!row || row.needs_manager_approval !== true) return NOT_HELD
  const approvedAt = typeof row.manager_approved_at === 'string' ? row.manager_approved_at : null
  return {
    held: !approvedAt,
    needsApproval: true,
    lines: Array.isArray(row.manager_custom_prices) ? (row.manager_custom_prices as CustomPriceLine[]) : [],
    approvedAt,
    approvedBy: typeof row.manager_approved_by === 'string' ? row.manager_approved_by : null,
  }
}

/** One order's hold. Its own query, so a missing column can't break the caller's. Never throws. */
export async function loadHold(db: Db, orderId: string): Promise<HoldState> {
  try {
    const { data, error } = await db.from('order_requests').select(COLS).eq('id', orderId).maybeSingle()
    if (error) return NOT_HELD
    return holdFromRow(data)
  } catch {
    return NOT_HELD
  }
}

/**
 * Right after submit_order(): mark the order held, with the hand-priced lines.
 * Tried twice; returns false if it couldn't be written (logged by the caller).
 */
export async function markNeedsApproval(db: Db, orderId: string, lines: CustomPriceLine[]): Promise<boolean> {
  if (!lines.length) return true
  for (let attempt = 0; attempt < 2; attempt++) {
    const { error } = await db.from('order_requests').update({ needs_manager_approval: true, manager_custom_prices: lines }).eq('id', orderId)
    if (!error) return true
    // Before migration 0112 the columns don't exist: nothing to hold with.
    if (error.code === 'PGRST204' || error.code === '42703') return false
  }
  return false
}

/** Approve one held order. 'not-held' when it never needed it; 'already' when approved before. */
export async function approveCustomPrices(db: Db, orderId: string, by: string, now = new Date()): Promise<'ok' | 'not-held' | 'already' | 'not-found'> {
  const hold = await loadHold(db, orderId)
  if (!hold.needsApproval) {
    const { data } = await db.from('order_requests').select('id').eq('id', orderId).maybeSingle()
    return data ? 'not-held' : 'not-found'
  }
  if (!hold.held) return 'already'
  const { data, error } = await db
    .from('order_requests')
    .update({ manager_approved_at: now.toISOString(), manager_approved_by: by })
    .eq('id', orderId)
    .eq('needs_manager_approval', true)
    .is('manager_approved_at', null)
    .select('id')
  if (error) throw new Error(error.message)
  return data?.length ? 'ok' : 'already'
}

/** Ids of orders waiting for approval (newest first). [] before 0112 or on error. */
export async function waitingIds(db: Db): Promise<string[]> {
  try {
    const { data, error } = await db
      .from('order_requests')
      .select('id')
      .eq('needs_manager_approval', true)
      .is('manager_approved_at', null)
      .is('dismissed_at', null)
      .order('created_at', { ascending: false })
      .limit(500)
    if (error) return []
    return ((data ?? []) as { id: string }[]).map((r) => r.id)
  } catch {
    return []
  }
}
