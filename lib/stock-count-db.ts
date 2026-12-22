import type { getAdminClient } from '@/lib/supabase'
import { productsForCount, type CountTarget } from '@/lib/stock-count'

type Db = ReturnType<typeof getAdminClient>

// Count sessions in the database (migration 0121, docs/STOCK-COUNT-PLAN.md
// phase 2). Server-only. Erply is read when a line is opened (the snapshot);
// nothing is written to Erply here: Apply is phase 3.

export interface CountProduct { id: string; sku: string; name: string; image_url: string | null; barcode: string | null; pick_bin_id: string | null; category_id: string | null }
export interface CountLineView {
  id: string
  product_id: string
  sku: string
  name: string
  image_url: string | null
  barcode: string | null
  counted_qty: number | null
  added_in_count: boolean
}
export interface CountView {
  id: string
  label: string
  status: string
  started_by: string
  started_at: string
  lines: CountLineView[]
}

const PRODUCT_COLS = 'id, sku, name, image_url, barcode, pick_bin_id, category_id'

async function snapshot(skus: string[]) {
  const { getErplyStockByCodes } = await import('@/lib/erply')
  return getErplyStockByCodes(skus)
}

/**
 * The open or submitted count (other than `exceptCountId`) already holding
 * any of these products, or null. A product on two unapplied counts would
 * have its correction sent to Erply twice (each applies counted - snapshot),
 * so every way onto a count checks this. Throws when it can't tell: callers
 * refuse rather than risk it.
 */
export async function openCountHolding(db: Db, productIds: string[], exceptCountId: string | null = null): Promise<{ id: string; label: string } | null> {
  if (productIds.length === 0) return null
  const { data: open, error } = await db.from('stock_counts').select('id, label').in('status', ['open', 'submitted'])
  if (error) throw new Error(`Could not check open counts: ${error.message}`)
  const others = ((open ?? []) as { id: string; label: string }[]).filter((c) => c.id !== exceptCountId)
  if (!others.length) return null
  for (let i = 0; i < productIds.length; i += 200) {
    const { data: busy, error: be } = await db.from('stock_count_lines').select('count_id').in('count_id', others.map((c) => c.id)).in('product_id', productIds.slice(i, i + 200)).limit(1)
    if (be) throw new Error(`Could not check open counts: ${be.message}`)
    const hit = (busy ?? [])[0] as { count_id: string } | undefined
    if (hit) return others.find((c) => c.id === hit.count_id) ?? { id: hit.count_id, label: '' }
  }
  return null
}

/**
 * Opens a count for a bin, a category, or a planned session's products
 * (/admin/count/plan): its active products, each with Erply's stock now.
 */
export async function startCount(db: Db, target: CountTarget, actor: string): Promise<{ id: string } | { error: string }> {
  let label: string
  let query = db.from('products').select(PRODUCT_COLS).eq('is_active', true)
  if ('binId' in target) {
    const { data: bin } = await db.from('bins').select('id, code').eq('id', target.binId).maybeSingle()
    if (!bin) return { error: 'Bin not found.' }
    label = (bin as { code: string }).code
    query = query.eq('pick_bin_id', target.binId)
  } else if ('productIds' in target) {
    label = target.label.trim().slice(0, 80) || 'Planned count'
    if (target.productIds.length === 0) return { error: 'No products in this session.' }
    query = query.in('id', target.productIds)
  } else {
    const { data: cat } = await db.from('categories').select('id, name').eq('id', target.categoryId).maybeSingle()
    if (!cat) return { error: 'Category not found.' }
    label = (cat as { name: string }).name
    query = query.eq('category_id', target.categoryId).is('pick_bin_id', null)
  }
  const { data: rows, error } = await query.order('sku').limit(1000)
  if (error) return { error: error.message }
  const products = productsForCount((rows ?? []) as CountProduct[], target)
  // Already being counted (any open or submitted count, any kind): don't open a second one.
  const holding = await openCountHolding(db, products.map((p) => p.id)).catch((e: Error) => ({ id: '', label: '', failed: e.message }))
  if (holding && 'failed' in holding) return { error: holding.failed }
  if (holding) return { error: `Some of these products are already on the open count "${holding.label}". Finish or cancel it first, then try again.` }

  const { data: count, error: cErr } = await db.from('stock_counts').insert({
    bin_id: 'binId' in target ? target.binId : null,
    category_id: 'categoryId' in target ? target.categoryId : null,
    label,
    started_by: actor,
  }).select('id').single()
  if (cErr || !count) return { error: cErr?.message ?? 'Could not start the count.' }
  const id = (count as { id: string }).id
  if (!products.length) return { id }

  const erply = await snapshot(products.map((p) => p.sku))
  const now = new Date().toISOString()
  // Same keys on every row (CLAUDE.md bulk-write rule).
  const { error: lErr } = await db.from('stock_count_lines').insert(products.map((p) => {
    const e = erply.get(p.sku.trim().toUpperCase())
    return {
      count_id: id, product_id: p.id, sku: p.sku,
      erply_product_id: e?.productId ?? null, snapshot_qty: e?.stockQty ?? null, snapshot_at: e ? now : null,
      added_in_count: false,
    }
  }))
  if (lErr) {
    await db.from('stock_counts').delete().eq('id', id)
    return { error: lErr.message }
  }
  return { id }
}

/** A count with its lines (product name, photo, barcode). No Erply numbers: counting is blind. */
export async function loadCount(db: Db, id: string): Promise<CountView | null> {
  const { data: c } = await db.from('stock_counts').select('id, label, status, started_by, started_at').eq('id', id).maybeSingle()
  if (!c) return null
  const { data: lines } = await db
    .from('stock_count_lines')
    .select('id, product_id, sku, counted_qty, added_in_count, created_at')
    .eq('count_id', id)
    .order('created_at')
    .order('sku')
  const ls = (lines ?? []) as { id: string; product_id: string; sku: string; counted_qty: number | null; added_in_count: boolean }[]
  const { data: prods } = ls.length ? await db.from('products').select('id, name, image_url, barcode').in('id', ls.map((l) => l.product_id)) : { data: [] }
  const by = new Map(((prods ?? []) as { id: string; name: string; image_url: string | null; barcode: string | null }[]).map((p) => [p.id, p]))
  // Field by field, so Erply's numbers (snapshot_qty) can't reach the count screen.
  const cc = c as Omit<CountView, 'lines'>
  return {
    id: cc.id, label: cc.label, status: cc.status, started_by: cc.started_by, started_at: cc.started_at,
    lines: ls.map((l) => ({
      id: l.id, product_id: l.product_id, sku: l.sku, counted_qty: l.counted_qty, added_in_count: l.added_in_count,
      name: by.get(l.product_id)?.name ?? l.sku, image_url: by.get(l.product_id)?.image_url ?? null, barcode: by.get(l.product_id)?.barcode ?? null,
    })),
  }
}

async function openCount(db: Db, id: string): Promise<boolean> {
  const { data } = await db.from('stock_counts').select('status').eq('id', id).maybeSingle()
  return (data as { status: string } | null)?.status === 'open'
}

/** Saves one counted number (0 = none here). Only while the count is open. */
export async function saveLineCount(db: Db, countId: string, lineId: string, counted: number): Promise<{ ok: true } | { error: string }> {
  if (!Number.isInteger(counted) || counted < 0 || counted > 1_000_000) return { error: 'Enter a whole number, 0 or more.' }
  if (!(await openCount(db, countId))) return { error: 'This count is no longer open.' }
  const { data, error } = await db.from('stock_count_lines')
    .update({ counted_qty: counted, counted_at: new Date().toISOString() })
    .eq('id', lineId).eq('count_id', countId).is('applied_at', null)
    .select('id')
  if (error) return { error: error.message }
  return data?.length ? { ok: true } : { error: 'Line not found.' }
}

/**
 * A scanned barcode or typed SKU: its line in this count, or (found here but
 * not on the list) a new line with Erply's stock now. Barcode first, exact;
 * then SKU, ignoring case.
 */
export async function findOrAddLine(db: Db, countId: string, code: string): Promise<{ lineId: string; added: boolean } | { error: string }> {
  const c = code.trim()
  if (!c) return { error: 'Scan or type a barcode or SKU.' }
  if (!(await openCount(db, countId))) return { error: 'This count is no longer open.' }
  let { data: hits } = await db.from('products').select('id, sku').eq('barcode', c).limit(2)
  if (!hits?.length) ({ data: hits } = await db.from('products').select('id, sku').ilike('sku', c.replace(/[%_\\]/g, (m) => `\\${m}`)).limit(2))
  if (!hits?.length) return { error: `No product with barcode or SKU "${c}".` }
  if (hits.length > 1) return { error: `"${c}" matches more than one product: type the SKU instead.` }
  const p = hits[0] as { id: string; sku: string }
  const { data: existing } = await db.from('stock_count_lines').select('id').eq('count_id', countId).eq('product_id', p.id).maybeSingle()
  if (existing) return { lineId: (existing as { id: string }).id, added: false }
  // On another open count: counting it here too would send its correction twice.
  const holding = await openCountHolding(db, [p.id], countId).catch((e: Error) => ({ id: '', label: '', failed: e.message }))
  if (holding && 'failed' in holding) return { error: holding.failed }
  if (holding) return { error: `${p.sku} is on the open count "${holding.label}": count it there.` }
  const e = (await snapshot([p.sku])).get(p.sku.trim().toUpperCase())
  const { data: line, error } = await db.from('stock_count_lines').insert({
    count_id: countId, product_id: p.id, sku: p.sku,
    erply_product_id: e?.productId ?? null, snapshot_qty: e?.stockQty ?? null, snapshot_at: e ? new Date().toISOString() : null,
    added_in_count: true,
  }).select('id').single()
  if (error || !line) return { error: error?.message ?? 'Could not add it.' }
  return { lineId: (line as { id: string }).id, added: true }
}

/** Open -> submitted (ready for review); open or submitted -> cancelled. Never once applied. */
export async function setCountStatus(db: Db, countId: string, to: 'submitted' | 'cancelled'): Promise<{ ok: true } | { error: string }> {
  const patch = to === 'submitted' ? { status: 'submitted', submitted_at: new Date().toISOString() } : { status: 'cancelled' }
  const from = to === 'submitted' ? ['open'] : ['open', 'submitted']
  const { data, error } = await db.from('stock_counts').update(patch).eq('id', countId).in('status', from).select('id')
  if (error) return { error: error.message }
  return data?.length ? { ok: true } : { error: to === 'submitted' ? 'This count is no longer open.' : 'This count can no longer be cancelled.' }
}
