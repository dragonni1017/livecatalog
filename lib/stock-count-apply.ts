import type { getAdminClient } from '@/lib/supabase'
import { countChange, planApply, readBackOk, swingFlag, type CountLine, type SwingFlag } from '@/lib/stock-count'

type Db = ReturnType<typeof getAdminClient>

// Review and apply a submitted count (docs/STOCK-COUNT-PLAN.md phase 3).
//
// Apply, in order:
//  1. claim the count: submitted -> applied, guarded, so a double tap or a
//     second phone can't apply it twice;
//  2. Erply's stock now for each changed product (the "before");
//  3. an audit_log row per product, before anything changes;
//  4. mark each line sent (applied_at) BEFORE sending: an Erply error leaves
//     it flagged "check Erply", never retried (a retry after an ambiguous
//     error could double the change);
//  5. write-offs, then registrations, warehouse 1;
//  6. read back: Erply should show before + change;
//  7. mirror Erply's figure to the catalog via adjust_stock (its own
//     stock_adjustments row).

export interface ErplyStockDeps {
  stockByCodes: (codes: string[]) => Promise<Map<string, { productId: number; stockQty: number }>>
  writeOff: (items: { productId: number; removeQty: number }[]) => Promise<unknown>
  register: (items: { productId: number; addQty: number }[]) => Promise<unknown>
}

async function realErply(): Promise<ErplyStockDeps> {
  const e = await import('@/lib/erply')
  return { stockByCodes: (c) => e.getErplyStockByCodes(c), writeOff: (i) => e.saveInventoryWriteOff(i), register: (i) => e.saveInventoryRegistration(i) }
}

export interface ReviewLine {
  id: string
  sku: string
  name: string
  snapshot_qty: number | null
  counted_qty: number | null
  change: number | null
  flag: SwingFlag
  added_in_count: boolean
  applied_at: string | null
  result: string | null
}
export interface CountReview { id: string; label: string; status: string; started_by: string; started_at: string; applied_by: string | null; applied_at: string | null; lines: ReviewLine[] }

/** A count with Erply's snapshot next to each counted number, for the review screen. */
export async function loadReview(db: Db, id: string): Promise<CountReview | null> {
  const { data: c } = await db.from('stock_counts').select('id, label, status, started_by, started_at, applied_by, applied_at').eq('id', id).maybeSingle()
  if (!c) return null
  const { data: lines } = await db.from('stock_count_lines')
    .select('id, product_id, sku, snapshot_qty, counted_qty, added_in_count, applied_at, result, change_qty')
    .eq('count_id', id).order('created_at').order('sku')
  type L = { id: string; product_id: string; sku: string; snapshot_qty: number | null; counted_qty: number | null; added_in_count: boolean; applied_at: string | null; result: string | null; change_qty: number | null }
  const ls = (lines ?? []) as L[]
  const { data: prods } = ls.length ? await db.from('products').select('id, name').in('id', ls.map((l) => l.product_id)) : { data: [] }
  const name = new Map(((prods ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name]))
  return {
    ...(c as Omit<CountReview, 'lines'>),
    lines: ls.map((l) => ({
      id: l.id, sku: l.sku, name: name.get(l.product_id) ?? l.sku,
      snapshot_qty: l.snapshot_qty, counted_qty: l.counted_qty,
      change: l.applied_at ? l.change_qty : countChange(l.snapshot_qty, l.counted_qty),
      flag: swingFlag(l.snapshot_qty, l.counted_qty), added_in_count: l.added_in_count,
      applied_at: l.applied_at, result: l.result,
    })),
  }
}

/** Submitted -> open again, to fix a count before it's applied. */
export async function reopenCount(db: Db, id: string): Promise<{ ok: true } | { error: string }> {
  const { data, error } = await db.from('stock_counts').update({ status: 'open', submitted_at: null }).eq('id', id).eq('status', 'submitted').select('id')
  if (error) return { error: error.message }
  return data?.length ? { ok: true } : { error: 'Only a submitted count can be reopened.' }
}

export interface ApplyResult { ok: boolean; applied: number; unchanged: number; skipped: { sku: string; reason: string }[]; problems: { sku: string; reason: string }[] }

export async function applyCount(db: Db, id: string, actor: string, deps?: ErplyStockDeps): Promise<ApplyResult | { error: string }> {
  // 1. Claim.
  const now = new Date().toISOString()
  const { data: claimed, error: cErr } = await db.from('stock_counts')
    .update({ status: 'applied', applied_at: now, applied_by: actor })
    .eq('id', id).eq('status', 'submitted').select('id, label')
  if (cErr) return { error: cErr.message }
  if (!claimed?.length) return { error: 'Only a submitted count can be applied (already applied, or reopened).' }
  const label = (claimed[0] as { label: string }).label
  const erply = deps ?? (await realErply())

  const { data: rows } = await db.from('stock_count_lines')
    .select('id, product_id, sku, erply_product_id, snapshot_qty, counted_qty, applied_at')
    .eq('count_id', id)
  const lines = (rows ?? []) as CountLine[]
  const plan = planApply(lines)
  const byId = new Map(lines.map((l) => [l.id, l]))
  const problems: { sku: string; reason: string }[] = []

  // Counted, no change: done, nothing to send.
  for (const lineId of plan.unchanged) {
    await db.from('stock_count_lines').update({ applied_at: now, change_qty: 0, result: 'ok (no change)' }).eq('id', lineId).is('applied_at', null)
  }

  const moves = [...plan.remove.map((m) => ({ ...m, change: -m.qty })), ...plan.add.map((m) => ({ ...m, change: m.qty }))]
  if (moves.length) {
    // 2. Erply's stock now, per product.
    const before = await erply.stockByCodes(moves.map((m) => byId.get(m.lineId)!.sku))
    // 3 + 4. Audit first, then mark each line sent (guarded on not yet sent).
    const sending: typeof moves = []
    for (const m of moves) {
      const l = byId.get(m.lineId)!
      const b = before.get(l.sku.trim().toUpperCase())
      if (!b) { problems.push({ sku: l.sku, reason: 'not found in Erply at apply time' }); continue }
      const { error: aErr } = await db.from('audit_log').insert({
        action: 'stock_count_applied', entity_type: 'product', entity_id: l.product_id, entity_label: l.sku,
        old_value: `Erply ${b.stockQty} (counted ${l.counted_qty}, Erply had ${l.snapshot_qty} when opened)`,
        new_value: `Erply ${b.stockQty + m.change} (${m.change > 0 ? '+' : ''}${m.change}, count ${label})`,
        performed_by: actor,
      })
      if (aErr) { problems.push({ sku: l.sku, reason: `audit row failed: ${aErr.message}` }); continue }
      const { data: marked } = await db.from('stock_count_lines')
        .update({ applied_at: now, change_qty: m.change, result: 'sending' })
        .eq('id', m.lineId).is('applied_at', null).select('id')
      if (!marked?.length) { problems.push({ sku: l.sku, reason: 'already applied' }); continue }
      sending.push(m)
    }
    // 5. Erply: removals, then additions.
    const send = async (kind: 'remove' | 'add') => {
      const part = sending.filter((m) => (kind === 'remove' ? m.change < 0 : m.change > 0))
      if (!part.length) return
      try {
        if (kind === 'remove') await erply.writeOff(part.map((m) => ({ productId: m.productId, removeQty: m.qty })))
        else await erply.register(part.map((m) => ({ productId: m.productId, addQty: m.qty })))
      } catch (err) {
        const msg = `Erply ${kind === 'remove' ? 'write-off' : 'registration'} failed: ${err instanceof Error ? err.message : err}. Check Erply before recounting (not retried).`
        for (const m of part) {
          await db.from('stock_count_lines').update({ result: msg }).eq('id', m.lineId)
          problems.push({ sku: byId.get(m.lineId)!.sku, reason: msg })
        }
        sending.splice(0, sending.length, ...sending.filter((m) => !part.includes(m)))
      }
    }
    await send('remove')
    await send('add')
    // 6 + 7. Read back, mirror to the catalog.
    if (sending.length) {
      const after = await erply.stockByCodes(sending.map((m) => byId.get(m.lineId)!.sku))
      for (const m of sending) {
        const l = byId.get(m.lineId)!
        const k = l.sku.trim().toUpperCase()
        const b = before.get(k)!.stockQty
        const a = after.get(k)?.stockQty
        let result = 'ok'
        if (a === undefined) result = 'sent; Erply could not be read back'
        else if (!readBackOk(b, m.change, a)) result = `sent; Erply reads ${a}, expected ${b + m.change} (something else moved it)`
        if (a !== undefined) {
          const { data: cat } = await db.from('products').select('stock_qty').eq('id', l.product_id).maybeSingle()
          const cur = (cat as { stock_qty: number | null } | null)?.stock_qty ?? 0
          if (a - cur !== 0) {
            const { error: rErr } = await db.rpc('adjust_stock', { p_sku: l.sku, p_delta: a - cur, p_reason: `stock count ${label}`, p_changed_by_email: actor })
            if (rErr) result += `; catalog not updated (${rErr.message}): the nightly sync will copy it`
          }
        }
        await db.from('stock_count_lines').update({ result }).eq('id', m.lineId)
        if (result !== 'ok') problems.push({ sku: l.sku, reason: result })
      }
    }
  }
  const applied = (await db.from('stock_count_lines').select('id').eq('count_id', id).eq('result', 'ok')).data?.length ?? 0
  return { ok: problems.length === 0, applied, unchanged: plan.unchanged.length, skipped: plan.skipped.map((s) => ({ sku: s.sku, reason: s.reason })), problems }
}
