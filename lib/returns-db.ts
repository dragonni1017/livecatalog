import type { getAdminClient } from '@/lib/supabase'
import type { ReturnRequest, ReturnRequestItem } from '@/lib/returns'

type Db = ReturnType<typeof getAdminClient>

const FIELDS = 'id, rma_number, order_id, status, reason, details, photo_paths, requested_by, created_at, decided_at, decided_by, decision_note, credit_issued_at, credit_issued_by'

// Requests with their items. Two plain queries rather than an embed, so the
// return tables never add a relationship path to existing embeds.
async function withItems(db: Db, rows: Omit<ReturnRequest, 'items'>[]): Promise<ReturnRequest[]> {
  if (rows.length === 0) return []
  const { data: items, error } = await db
    .from('return_request_items')
    .select('return_id, order_item_id, sku, name, unit_price_cents, qty')
    .in('return_id', rows.map((r) => r.id))
  if (error) throw new Error(error.message)
  const byReturn = new Map<string, ReturnRequestItem[]>()
  for (const { return_id, ...it } of items ?? []) {
    const list = byReturn.get(return_id) ?? []
    list.push(it)
    byReturn.set(return_id, list)
  }
  return rows.map((r) => ({ ...r, items: byReturn.get(r.id) ?? [] }))
}

export async function loadReturnsForOrder(db: Db, orderId: string): Promise<ReturnRequest[]> {
  const { data, error } = await db.from('return_requests').select(FIELDS).eq('order_id', orderId).order('created_at')
  if (error) throw new Error(error.message)
  return withItems(db, (data ?? []) as Omit<ReturnRequest, 'items'>[])
}

export async function loadReturns(db: Db, opts: { status?: string; limit?: number } = {}): Promise<ReturnRequest[]> {
  let q = db.from('return_requests').select(FIELDS).order('created_at', { ascending: false }).limit(opts.limit ?? 200)
  if (opts.status) q = q.eq('status', opts.status)
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return withItems(db, (data ?? []) as Omit<ReturnRequest, 'items'>[])
}
