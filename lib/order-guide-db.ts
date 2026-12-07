import type { getAdminClient } from '@/lib/supabase'
import {
  isAvailable, mergeGuideItems, validateGuideItems,
  type GuideItemRow, type GuideItemView, type GuideProduct,
} from '@/lib/order-guide'

type Db = ReturnType<typeof getAdminClient>

// Order guide reads/writes (migration 0100). Two plain queries, never an
// embed, so the products FK adds no ambiguous relationship path (PGRST201).
// Every function is keyed by the customer's email; the routes decide whose
// email that may be (session, admin, or the customer's own rep).

export class GuideUnavailableError extends Error {
  constructor() { super('Order guides are not set up yet (migration 0100).') }
}
// Missing table: PGRST205 (schema cache) or 42P01 (undefined table).
const missingTable = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === 'PGRST205' || e.code === '42P01' || /order_guide/.test(e.message ?? '') && /schema cache|does not exist/.test(e.message ?? ''))

export const normEmail = (e: string) => e.trim().toLowerCase()

const PRODUCT_COLS = 'id, sku, name, image_url, stock_qty, is_active, manually_hidden, price_cents, case_price_cents'

async function guideId(db: Db, email: string, create: boolean, actor: string): Promise<string | null> {
  const { data, error } = await db.from('order_guides').select('id').eq('email', normEmail(email)).maybeSingle()
  if (missingTable(error)) throw new GuideUnavailableError()
  if (error) throw new Error(error.message)
  if (data) return data.id as string
  if (!create) return null
  const { data: made, error: e2 } = await db
    .from('order_guides')
    .upsert({ email: normEmail(email), updated_by: actor }, { onConflict: 'email' })
    .select('id')
    .single()
  if (e2 || !made) throw new Error(e2?.message ?? 'could not create the order guide')
  return made.id as string
}

async function loadRows(db: Db, id: string): Promise<GuideItemRow[]> {
  const { data, error } = await db
    .from('order_guide_items')
    .select('product_id, qty, unit, unit_size, position, note')
    .eq('guide_id', id)
    .order('position')
  if (error) throw new Error(error.message)
  return (data ?? []) as GuideItemRow[]
}

/** The guide with each product; prices nulled unless `withPrices`. */
export async function loadGuide(db: Db, email: string, opts: { withPrices: boolean }): Promise<GuideItemView[]> {
  const id = await guideId(db, email, false, '')
  if (!id) return []
  const rows = await loadRows(db, id)
  if (!rows.length) return []
  const { data, error } = await db.from('products').select(PRODUCT_COLS).in('id', rows.map((r) => r.product_id))
  if (error) throw new Error(error.message)
  const byId = new Map((data ?? []).map((p) => [p.id as string, p as GuideProduct]))
  return rows.map((r) => {
    const p = byId.get(r.product_id) ?? null
    const product = p && !opts.withPrices ? { ...p, price_cents: null, case_price_cents: null } : p
    return { ...r, product, available: isAvailable(p) }
  })
}

async function productsFor(db: Db, ids: string[]): Promise<Map<string, { id: string; name: string }>> {
  if (!ids.length) return new Map()
  const { data, error } = await db.from('products').select('id, name').in('id', ids.slice(0, 500))
  if (error) throw new Error(error.message)
  return new Map((data ?? []).map((p) => [p.id as string, p as { id: string; name: string }]))
}
const idsOf = (input: unknown) =>
  Array.isArray(input) ? [...new Set(input.map((r) => (r as { product_id?: unknown })?.product_id).filter((x): x is string => typeof x === 'string'))] : []

async function writeRows(db: Db, id: string, rows: GuideItemRow[], actor: string): Promise<void> {
  // Replace the list: delete what's gone, upsert the rest (every row carries
  // every key: CLAUDE.md bulk-upsert rule).
  const keep = rows.map((r) => r.product_id)
  let del = db.from('order_guide_items').delete().eq('guide_id', id)
  if (keep.length) del = del.not('product_id', 'in', `(${keep.map((k) => `"${k.replace(/"/g, '')}"`).join(',')})`)
  const { error: dErr } = await del
  if (dErr) throw new Error(dErr.message)
  if (rows.length) {
    const { error } = await db
      .from('order_guide_items')
      .upsert(rows.map((r) => ({ guide_id: id, ...r })), { onConflict: 'guide_id,product_id' })
    if (error) throw new Error(error.message)
  }
  await db.from('order_guides').update({ updated_at: new Date().toISOString(), updated_by: actor }).eq('id', id)
}

/** Replace the whole list (the editor's Save). */
export async function replaceGuide(db: Db, email: string, input: unknown, actor: string): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const checked = validateGuideItems(input, await productsFor(db, idsOf(input)))
  if (!checked.ok) return checked
  const id = (await guideId(db, email, true, actor))!
  await writeRows(db, id, checked.rows, actor)
  return { ok: true, count: checked.rows.length }
}

/** Add items (product page, past order): pieces add up for products already there. */
export async function addToGuide(db: Db, email: string, input: unknown, actor: string): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const checked = validateGuideItems(input, await productsFor(db, idsOf(input)))
  if (!checked.ok) return checked
  const id = (await guideId(db, email, true, actor))!
  const merged = mergeGuideItems(await loadRows(db, id), checked.rows)
  await writeRows(db, id, merged, actor)
  return { ok: true, count: merged.length }
}

/** Whether order guides exist yet (migration applied). Never throws. */
export async function guidesAvailable(db: Db): Promise<boolean> {
  const { error } = await db.from('order_guides').select('id').limit(1)
  return !error
}
