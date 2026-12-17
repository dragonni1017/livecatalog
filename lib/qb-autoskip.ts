import type { getAdminClient } from '@/lib/supabase'

type Db = ReturnType<typeof getAdminClient>

// Auto-skip for "New item" rows on /admin/quickbooks-changes (owner, 2026-12-16).
//
// The item pull raises "New item" the first time it sees a QuickBooks item.
// Many are old items nobody sells (90 skipped by hand 2026-12-16), but "no
// sales in 12 months" alone would also skip real new products: of the 104 new
// items the office created 2026-12-07..16, 78 had no sales and were on no
// container list. So an item is skipped only when ALL hold:
//   - created in QuickBooks over 12 months ago (TimeCreated, migration 0120;
//     no date = never skipped),
//   - no QuickBooks invoice line for its SKU in 12 months,
//   - on no container list (shipment_lines),
//   - not already a catalog product.
// It lands in Skipped with AUTO_SKIP_NOTE (reopenable). If it sells later,
// the nightly job reopens it (reopenSoldAutoSkips).
//
// ON since 2026-12-17: over the real QuickBooks dates it skipped all 90
// hand-skipped junk items and none of the 104 products the office created
// (data/autoskip-check-20261216.mts). Set false to stop it.
export const AUTO_SKIP_ENABLED = true

export const AUTO_SKIP_MIN_AGE_DAYS = 365
export const AUTO_SKIP_SALES_DAYS = 365
export const AUTO_SKIP_NOTE = 'Auto-skipped: in QuickBooks over 12 months, no sales in 12 months, not on a container list.'
export const AUTO_SKIP_REOPEN_NOTE = 'Reopened: sold after it was auto-skipped.'

const DAY = 864e5
export const skuKey = (s: string | null | undefined) => (s ?? '').trim().toUpperCase()

/** True when a new item should go straight to Skipped. Pure. */
export function shouldAutoSkip(
  item: { sku: string; timeCreated?: string | null; hasProduct: boolean },
  sold: Set<string>,
  onContainer: Set<string>,
  now = new Date(),
): boolean {
  if (item.hasProduct) return false
  const created = item.timeCreated ? Date.parse(item.timeCreated) : NaN
  if (!Number.isFinite(created)) return false
  if (now.getTime() - created < AUTO_SKIP_MIN_AGE_DAYS * DAY) return false
  const k = skuKey(item.sku)
  return !sold.has(k) && !onContainer.has(k)
}

/**
 * The SKUs (upper-cased) among `skus` with a QuickBooks invoice line in the
 * last 12 months, and those on a container list. null when the invoice lines
 * look missing (none at all in 45 days: the weekly pull may be broken), so
 * nothing is skipped on bad data.
 */
export async function salesAndContainers(db: Db, skus: string[], now = new Date()): Promise<{ sold: Set<string>; onContainer: Set<string> } | null> {
  const since = new Date(now.getTime() - AUTO_SKIP_SALES_DAYS * DAY).toISOString().slice(0, 10)
  const recent = new Date(now.getTime() - 45 * DAY).toISOString().slice(0, 10)
  const { data: any1, error: e0 } = await db.from('qb_invoice_lines').select('txn_id').gte('txn_date', recent).limit(1)
  if (e0 || !any1?.length) return null
  // QuickBooks and the catalog differ in case; ask for the common spellings.
  const variants = [...new Set(skus.flatMap((s) => [s.trim(), s.trim().toUpperCase(), s.trim().toLowerCase()]))]
  const sold = new Set<string>()
  const onContainer = new Set<string>()
  for (let i = 0; i < variants.length; i += 200) {
    const part = variants.slice(i, i + 200)
    const [l, c] = await Promise.all([
      db.from('qb_invoice_lines').select('sku').in('sku', part).gte('txn_date', since).limit(5000),
      db.from('shipment_lines').select('sku').in('sku', part).limit(5000),
    ])
    if (l.error || c.error) return null
    for (const r of (l.data ?? []) as { sku: string | null }[]) sold.add(skuKey(r.sku))
    for (const r of (c.data ?? []) as { sku: string | null }[]) onContainer.add(skuKey(r.sku))
  }
  return { sold, onContainer }
}

/**
 * Nightly: an auto-skipped new item whose SKU has sold since goes back to
 * pending. Returns how many were reopened. Never throws.
 */
export async function reopenSoldAutoSkips(db: Db, now = new Date()): Promise<number> {
  try {
    const { data, error } = await db
      .from('qb_change_review_items')
      .select('id, sku')
      .eq('kind', 'new_item')
      .eq('status', 'skipped')
      .eq('note', AUTO_SKIP_NOTE)
      .limit(2000)
    if (error || !data?.length) return 0
    const facts = await salesAndContainers(db, data.map((r) => r.sku), now)
    if (!facts) return 0
    const ids = data.filter((r) => facts.sold.has(skuKey(r.sku))).map((r) => r.id)
    if (!ids.length) return 0
    const { data: done } = await db
      .from('qb_change_review_items')
      .update({ status: 'pending', note: AUTO_SKIP_REOPEN_NOTE, decided_at: null })
      .in('id', ids)
      .eq('status', 'skipped')
      .eq('note', AUTO_SKIP_NOTE)
      .select('id')
    return done?.length ?? 0
  } catch {
    return 0
  }
}
