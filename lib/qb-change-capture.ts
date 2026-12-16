import type { getAdminClient } from '@/lib/supabase'
import { diffQbItems, shouldAutoRequestItemPull, type PulledQbItem, type QbChange, type StoredQbItem } from '@/lib/qb-changes'
import { AUTO_SKIP_ENABLED, AUTO_SKIP_NOTE, salesAndContainers, shouldAutoSkip } from '@/lib/qb-autoskip'

type Db = ReturnType<typeof getAdminClient>

/**
 * Records what a pulled page changes, BEFORE app/api/qbwc/route.ts upserts it
 * over qb_item_directory (after which the old values are gone). An open row
 * (pending/flagged) for the same item and kind is updated to the newest
 * value instead of adding another; one that's back to its old value is
 * closed as skipped. Returns the number of rows written.
 */
export async function recordQbChanges(db: Db, pulled: PulledQbItem[]): Promise<number> {
  const ids = [...new Set(pulled.map((p) => p.listId))]
  if (!ids.length) return 0
  const { data: known, error } = await db
    .from('qb_item_directory')
    .select('qb_item_list_id, sku, sales_desc, sales_price, is_active')
    .in('qb_item_list_id', ids)
  if (error) throw new Error(`directory read: ${error.message}`)
  let directoryWasEmpty = false
  if (!known?.length) {
    // Not a HEAD count: that hides errors (CLAUDE.md).
    const { data: any1, error: e1 } = await db.from('qb_item_directory').select('qb_item_list_id').limit(1)
    if (e1) throw new Error(`directory read: ${e1.message}`)
    directoryWasEmpty = !any1?.length
  }
  const changes = diffQbItems((known ?? []) as StoredQbItem[], pulled, directoryWasEmpty)
  if (!changes.length) return 0

  const skus = [...new Set(changes.map((c) => c.sku))]
  const { data: prods } = await db.from('products').select('id, sku').in('sku', skus)
  const productBySku = new Map<string, string>()
  const dup = new Set<string>()
  for (const p of (prods ?? []) as { id: string; sku: string }[]) {
    if (productBySku.has(p.sku)) dup.add(p.sku)
    productBySku.set(p.sku, p.id)
  }
  const productId = (sku: string) => (dup.has(sku) ? null : productBySku.get(sku) ?? null)

  const { data: open, error: e2 } = await db
    .from('qb_change_review_items')
    .select('id, qb_item_list_id, kind, old_value, old_case_cents')
    .in('status', ['pending', 'flagged'])
    .in('qb_item_list_id', ids)
  if (e2) throw new Error(`review read: ${e2.message}`)
  const openBy = new Map(((open ?? []) as { id: string; qb_item_list_id: string; kind: string; old_value: string | null; old_case_cents: number | null }[]).map((o) => [`${o.qb_item_list_id}|${o.kind}`, o]))

  const now = new Date().toISOString()
  const inserts: (QbChange & { product_id: string | null })[] = []
  let written = 0
  for (const c of changes) {
    const o = openBy.get(`${c.qb_item_list_id}|${c.kind}`)
    if (!o) { inserts.push({ ...c, product_id: productId(c.sku) }); continue }
    // Already open: keep its original "old", move "new" on.
    const backToOld = c.kind === 'price' ? o.old_case_cents === c.new_case_cents : (o.old_value ?? '') === (c.new_value ?? '')
    const patch = backToOld
      ? { status: 'skipped', note: 'Changed back in QuickBooks before review.', new_value: c.new_value, new_case_cents: c.new_case_cents, decided_at: now }
      : { new_value: c.new_value, new_case_cents: c.new_case_cents, detected_at: now }
    const { error: ue } = await db.from('qb_change_review_items').update(patch).eq('id', o.id)
    if (ue) throw new Error(`review update: ${ue.message}`)
    written++
  }
  if (inserts.length) {
    // Old, never-sold new items go straight to Skipped (lib/qb-autoskip.ts).
    const skipIds = new Set<string>()
    const fresh = inserts.filter((c) => c.kind === 'new_item' && !c.product_id)
    if (AUTO_SKIP_ENABLED && fresh.length) {
      const facts = await salesAndContainers(db, fresh.map((c) => c.sku))
      if (facts) {
        const created = new Map(pulled.map((p) => [p.listId, p.timeCreated]))
        for (const c of fresh) {
          if (shouldAutoSkip({ sku: c.sku, timeCreated: created.get(c.qb_item_list_id), hasProduct: false }, facts.sold, facts.onContainer)) skipIds.add(c.qb_item_list_id)
        }
      }
    }
    // Same keys on every row (CLAUDE.md bulk-write rule): status, note and
    // decided_at on all, the table defaults for the rows that stay open.
    const { error: ie } = await db.from('qb_change_review_items').insert(inserts.map((c) => {
      const skip = c.kind === 'new_item' && skipIds.has(c.qb_item_list_id)
      return {
        qb_item_list_id: c.qb_item_list_id, sku: c.sku, kind: c.kind, old_value: c.old_value, new_value: c.new_value,
        old_case_cents: c.old_case_cents, new_case_cents: c.new_case_cents, product_id: c.product_id,
        status: skip ? 'skipped' : 'pending', note: skip ? AUTO_SKIP_NOTE : '', decided_at: skip ? now : null,
      }
    }))
    if (ie) throw new Error(`review insert: ${ie.message}`)
    written += inserts.length
  }
  return written
}

/**
 * The daily automatic item pull: when the last pull (requested or finished)
 * is 20+ hours old, request one, as the admin button does. Off with
 * QB_ITEM_PULL_DAILY=off. Returns true when it requested one.
 */
export async function autoRequestItemPull(db: Db, now = new Date()): Promise<boolean> {
  if (process.env.QB_ITEM_PULL_DAILY === 'off') return false
  const { data } = await db.from('qb_item_pull_state').select('status, requested_at, completed_at').eq('id', 1).maybeSingle()
  if (!shouldAutoRequestItemPull(data as { status: string | null; requested_at: string | null; completed_at: string | null } | null, now)) return false
  const at = now.toISOString()
  const { data: rows } = await db
    .from('qb_item_pull_state')
    .update({ status: 'requested', iterator_id: null, pulled_count: 0, error_message: null, requested_at: at, completed_at: null, updated_at: at })
    .eq('id', 1)
    .not('status', 'in', '("requested","in_progress")')
    .select('id')
  if (!rows?.length) return false
  await db.from('audit_log').insert({ action: 'qb_item_pull_requested', entity_type: 'qb_item_pull', entity_id: '1', entity_label: 'daily', new_value: 'requested', performed_by: 'qbwc daily item pull' })
  return true
}
