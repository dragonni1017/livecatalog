import type { getAdminClient } from '@/lib/supabase'
import {
  SAVED_ORDER_MAX_OPEN, validateHeader, validateSavedItems,
  type SavedHeader, type SavedItemRow, type SavedItemView, type SavedOrderFull, type SavedOrderRole, type SavedOrderSummary,
} from '@/lib/saved-orders'

type Db = ReturnType<typeof getAdminClient>

// Saved order reads/writes (migration 0102). Two plain queries, never an
// embed, so the products FK adds no ambiguous relationship path (PGRST201).
// Functions take an `owner` user id to scope to, or null for "any owner"
// (admin routes only); the routes decide which.

export class SavedOrdersUnavailableError extends Error {
  constructor() { super('Saved orders are not set up yet (migration 0102).') }
}
// Missing table: PGRST205 (schema cache) or 42P01 (undefined table).
const missingTable = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === 'PGRST205' || e.code === '42P01' || /saved_order/.test(e.message ?? '') && /schema cache|does not exist/.test(e.message ?? ''))
const check = (e: { code?: string; message?: string } | null) => {
  if (missingTable(e)) throw new SavedOrdersUnavailableError()
  if (e) throw new Error(e.message)
}

const HEADER_COLS = 'id, owner_user_id, owner_email, owner_role, label, customer_email, contact, notes, po_number, required_ship_date, tier_code, promo_code, created_at, updated_at, submitted_at, submitted_reference'
const PRODUCT_COLS = 'id, sku, name, image_url, is_active, manually_hidden'

type HeaderRow = SavedHeader & {
  id: string; owner_user_id: string; owner_email: string; owner_role: SavedOrderRole
  created_at: string; updated_at: string; submitted_at: string | null; submitted_reference: string | null
}

export interface Owner { userId: string; email: string; role: SavedOrderRole }

function summary(h: HeaderRow, itemCount: number): SavedOrderSummary {
  return {
    id: h.id, owner_email: h.owner_email, owner_role: h.owner_role, label: h.label,
    customer_email: h.customer_email, company: (h.contact as { company?: string } | null)?.company ?? null,
    item_count: itemCount, created_at: h.created_at, updated_at: h.updated_at,
    submitted_at: h.submitted_at, submitted_reference: h.submitted_reference,
  }
}

async function itemCounts(db: Db, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!ids.length) return out
  const { data, error } = await db.from('saved_order_items').select('saved_order_id').in('saved_order_id', ids)
  check(error)
  for (const r of data ?? []) out.set(r.saved_order_id as string, (out.get(r.saved_order_id as string) ?? 0) + 1)
  return out
}

/**
 * Saved orders, newest edit first. `owner` = that user's only; null = all
 * (admin). Submitted ones are left out unless `includeSubmitted`.
 */
export async function listSaved(
  db: Db,
  owner: string | null,
  opts: { includeSubmitted?: boolean; role?: SavedOrderRole; q?: string; limit?: number } = {},
): Promise<SavedOrderSummary[]> {
  let query = db.from('saved_orders').select(HEADER_COLS).order('updated_at', { ascending: false }).limit(opts.limit ?? 200)
  if (owner) query = query.eq('owner_user_id', owner)
  if (!opts.includeSubmitted) query = query.is('submitted_at', null)
  if (opts.role) query = query.eq('owner_role', opts.role)
  const { data, error } = await query
  check(error)
  let rows = (data ?? []) as HeaderRow[]
  const q = opts.q?.trim().toLowerCase()
  if (q) {
    rows = rows.filter((h) =>
      [h.label, h.owner_email, h.customer_email, (h.contact as { company?: string })?.company, (h.contact as { name?: string })?.name]
        .some((v) => typeof v === 'string' && v.toLowerCase().includes(q)),
    )
  }
  const counts = await itemCounts(db, rows.map((r) => r.id))
  return rows.map((h) => summary(h, counts.get(h.id) ?? 0))
}

async function header(db: Db, id: string, owner: string | null): Promise<HeaderRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  let query = db.from('saved_orders').select(HEADER_COLS).eq('id', id)
  if (owner) query = query.eq('owner_user_id', owner)
  const { data, error } = await query.maybeSingle()
  check(error)
  return (data as HeaderRow | null) ?? null
}

/**
 * One saved order with its items and products. Custom prices are nulled
 * unless `withPrices` (lib/price-access.ts); product prices are never sent:
 * the cart reprices against the session when the order is resumed.
 */
export async function getSaved(db: Db, id: string, owner: string | null, opts: { withPrices: boolean }): Promise<SavedOrderFull | null> {
  const h = await header(db, id, owner)
  if (!h) return null
  const { data, error } = await db
    .from('saved_order_items')
    .select('product_id, qty, unit, unit_size, custom_price_cents, position')
    .eq('saved_order_id', h.id)
    .order('position')
  check(error)
  const rows = (data ?? []) as SavedItemRow[]
  const byId = new Map<string, { id: string; sku: string; name: string; image_url: string | null; is_active: boolean; manually_hidden: boolean }>()
  if (rows.length) {
    const { data: prods, error: pErr } = await db.from('products').select(PRODUCT_COLS).in('id', rows.map((r) => r.product_id))
    if (pErr) throw new Error(pErr.message)
    for (const p of prods ?? []) byId.set(p.id as string, p as never)
  }
  const items: SavedItemView[] = rows.map((r) => {
    const p = byId.get(r.product_id)
    return {
      ...r,
      custom_price_cents: opts.withPrices ? r.custom_price_cents : null,
      product: p ? { id: p.id, sku: p.sku, name: p.name, image_url: p.image_url } : null,
      available: !!p && p.is_active && !p.manually_hidden,
    }
  })
  const { owner_user_id: _o, ...rest } = h
  void _o
  return { ...summary(h, items.length), ...rest, items }
}

async function productsFor(db: Db, input: unknown): Promise<Map<string, { id: string; name: string }>> {
  const ids = Array.isArray(input)
    ? [...new Set(input.map((r) => (r as { product_id?: unknown })?.product_id).filter((x): x is string => typeof x === 'string'))]
    : []
  if (!ids.length) return new Map()
  const { data, error } = await db.from('products').select('id, name').in('id', ids.slice(0, 500))
  if (error) throw new Error(error.message)
  return new Map((data ?? []).map((p) => [p.id as string, p as { id: string; name: string }]))
}

async function writeItems(db: Db, id: string, rows: SavedItemRow[]): Promise<void> {
  // Replace the list: delete what's gone, upsert the rest (every row carries
  // every key: CLAUDE.md bulk-upsert rule).
  const keep = rows.map((r) => r.product_id)
  let del = db.from('saved_order_items').delete().eq('saved_order_id', id)
  if (keep.length) del = del.not('product_id', 'in', `(${keep.map((k) => `"${k.replace(/"/g, '')}"`).join(',')})`)
  const { error: dErr } = await del
  check(dErr)
  if (rows.length) {
    const { error } = await db
      .from('saved_order_items')
      .upsert(rows.map((r) => ({ saved_order_id: id, ...r })), { onConflict: 'saved_order_id,product_id' })
    check(error)
  }
}

type WriteResult = { ok: true; id: string; count: number } | { ok: false; error: string; status?: number }

async function validate(db: Db, owner: Owner, body: unknown) {
  const b = (body ?? {}) as Record<string, unknown>
  const head = validateHeader(b, { role: owner.role, ownerEmail: owner.email })
  if (!head.ok) return head
  const items = validateSavedItems(b.items, await productsFor(db, b.items), { staff: owner.role !== 'customer' })
  if (!items.ok) return items
  return { ok: true as const, header: head.header, rows: items.rows }
}

/** Saves the cart as a new saved order owned by `owner`. */
export async function createSaved(db: Db, owner: Owner, body: unknown): Promise<WriteResult> {
  const v = await validate(db, owner, body)
  if (!v.ok) return v
  const { count, error: cErr } = await db
    .from('saved_orders')
    .select('id', { count: 'exact' })
    .eq('owner_user_id', owner.userId)
    .is('submitted_at', null)
    .limit(1)
  check(cErr)
  if ((count ?? 0) >= SAVED_ORDER_MAX_OPEN) {
    return { ok: false, error: `You have ${SAVED_ORDER_MAX_OPEN} saved orders. Delete some you no longer need first.` }
  }
  const { data, error } = await db
    .from('saved_orders')
    .insert({ owner_user_id: owner.userId, owner_email: owner.email.toLowerCase(), owner_role: owner.role, ...v.header })
    .select('id')
    .single()
  check(error)
  const id = (data as { id: string }).id
  try {
    await writeItems(db, id, v.rows)
  } catch (err) {
    // Don't leave an empty shell behind.
    await db.from('saved_orders').delete().eq('id', id)
    throw err
  }
  return { ok: true, id, count: v.rows.length }
}

/** Replaces an open saved order's contents. Only `owner`'s own; 404 when gone or already submitted. */
export async function updateSaved(db: Db, id: string, owner: Owner, body: unknown): Promise<WriteResult> {
  const h = await header(db, id, owner.userId)
  if (!h || h.submitted_at) return { ok: false, error: 'That saved order no longer exists or was already placed.', status: 404 }
  const v = await validate(db, owner, body)
  if (!v.ok) return v
  await writeItems(db, id, v.rows)
  const { error } = await db.from('saved_orders').update({ ...v.header, updated_at: new Date().toISOString() }).eq('id', id)
  check(error)
  return { ok: true, id, count: v.rows.length }
}

/** Deletes a saved order (items cascade). `owner` null = any (admin). */
export async function deleteSaved(db: Db, id: string, owner: string | null): Promise<{ label: string; owner_email: string } | null> {
  const h = await header(db, id, owner)
  if (!h) return null
  const { error } = await db.from('saved_orders').delete().eq('id', h.id)
  check(error)
  return { label: h.label, owner_email: h.owner_email }
}

/** Whether saved orders exist yet (migration applied). Never throws. */
export async function savedOrdersAvailable(db: Db): Promise<boolean> {
  try {
    const { error } = await db.from('saved_orders').select('id').limit(1)
    return !error
  } catch {
    return false
  }
}

/**
 * Records that the saved order was placed as order `reference`. Called by the
 * cart AFTER /api/orders succeeded, never before: it only checks the order
 * exists (and is newer than the saved order) and stamps the saved order. It
 * never touches order_requests, so it can't block or change the order.
 */
export async function markSubmitted(db: Db, id: string, owner: string, reference: string): Promise<'ok' | 'not-found' | 'no-order'> {
  const h = await header(db, id, owner)
  if (!h) return 'not-found'
  if (h.submitted_at) return 'ok'
  const ref = reference.trim().slice(0, 40)
  if (!ref) return 'no-order'
  const { data: order, error: oErr } = await db
    .from('order_requests')
    .select('id, created_at')
    .eq('reference_code', ref)
    .maybeSingle()
  if (oErr) throw new Error(oErr.message)
  if (!order || new Date(order.created_at as string) < new Date(h.created_at)) return 'no-order'
  const { error } = await db
    .from('saved_orders')
    .update({ submitted_at: new Date().toISOString(), submitted_reference: ref })
    .eq('id', h.id)
  check(error)
  return 'ok'
}
