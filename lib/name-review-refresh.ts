// Nightly (/api/sync): keeps pending /admin/name-review rows in step with
// the live product names, so Approve isn't refused because the name moved on
// after the row was queued (23 rows had drifted by 2026-12-30). Decisions
// are lib/name-review.ts refreshNameReviewRow; every change is audited, and
// each update is guarded on the row still being pending with the old name.
import { logAudit } from '@/lib/audit'
import { refreshNameReviewRow } from '@/lib/name-review'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

interface PendingRow {
  id: string
  batch: string
  product_id: string
  sku: string
  current_name: string
  suggested_name: string | null
}

const ACTOR = 'cron /api/sync (name review refresh)'

export async function refreshNameReview(db: Db): Promise<{ updated: string[]; skipped: string[] }> {
  const rows: PendingRow[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('name_review_items')
      .select('id, batch, product_id, sku, current_name, suggested_name')
      .eq('status', 'pending')
      .order('id')
      .range(from, from + 999)
    if (error) throw new Error(`name review lookup failed: ${error.message}`)
    rows.push(...((data ?? []) as PendingRow[]))
    if ((data ?? []).length < 1000) break
  }

  const live = new Map<string, string>()
  const ids = [...new Set(rows.map((r) => r.product_id))]
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db.from('products').select('id, name').in('id', ids.slice(i, i + 200))
    if (error) throw new Error(`product lookup failed: ${error.message}`)
    for (const p of (data ?? []) as { id: string; name: string }[]) live.set(p.id, p.name)
  }

  const updated: string[] = []
  const skipped: string[] = []
  for (const r of rows) {
    const now = live.get(r.product_id)
    const change = refreshNameReviewRow(r, now)
    if (!change) continue
    const patch = change.kind === 'ending'
      ? { current_name: change.current_name, suggested_name: change.suggested_name }
      : { status: 'skipped', decided_at: new Date().toISOString(), result: `skipped: already renamed outside this review (now "${now}")` }
    const { data: written, error } = await db
      .from('name_review_items')
      .update(patch)
      .eq('id', r.id)
      .eq('status', 'pending')
      .eq('current_name', r.current_name)
      .select('id')
    if (error) throw new Error(`name review refresh failed for ${r.sku}: ${error.message}`)
    if (!written || written.length === 0) continue // decided in between: left alone
    if (change.kind === 'ending') {
      updated.push(r.sku)
      await logAudit({
        action: 'name_review_updated', entity_type: 'product', entity_id: r.product_id, entity_label: r.sku,
        old_value: `expects "${r.current_name}", suggests ${r.suggested_name ? `"${r.suggested_name}"` : 'nothing'}`,
        new_value: `expects "${change.current_name}", suggests ${change.suggested_name ? `"${change.suggested_name}"` : 'nothing'}`,
        performed_by: ACTOR,
      })
    } else {
      skipped.push(r.sku)
      await logAudit({
        action: 'name_review_skipped', entity_type: 'product', entity_id: r.product_id, entity_label: r.sku,
        old_value: `pending (${r.batch}), expects "${r.current_name}"`, new_value: `already renamed: "${now}"`,
        performed_by: ACTOR,
      })
    }
  }
  return { updated, skipped }
}
