import { beforeEach, describe, expect, it, vi } from 'vitest'

// lib/stock-count-db.ts against an in-memory stand-in for Supabase and Erply.
const erply = vi.hoisted(() => ({ stock: new Map<string, { productId: number; stockQty: number }>() }))
vi.mock('@/lib/erply', () => ({
  getErplyStockByCodes: async (codes: string[]) => {
    const out = new Map<string, { productId: number; stockQty: number }>()
    for (const c of codes) { const v = erply.stock.get(c.toUpperCase()); if (v) out.set(c.toUpperCase(), v) }
    return out
  },
}))
const { startCount, findOrAddLine, saveLineCount, setCountStatus, loadCount } = await import('../lib/stock-count-db')

let T: Record<string, Record<string, unknown>[]>
let nextId = 0
function from(table: string) {
  let filters: ((r: Record<string, unknown>) => boolean)[] = []
  let patch: Record<string, unknown> | null = null
  let del = false
  let inserted: Record<string, unknown>[] | null = null
  const rows = () => (T[table] ?? []).filter((r) => filters.every((f) => f(r)))
  const run = () => {
    if (inserted) return { data: inserted, error: null }
    const hit = rows()
    if (patch) for (const r of hit) Object.assign(r, patch)
    if (del) T[table] = (T[table] ?? []).filter((r) => !hit.includes(r))
    return { data: hit, error: null }
  }
  const b: Record<string, unknown> = {
    select: () => b, order: () => b, limit: () => b,
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b },
    is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b },
    in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return b },
    ilike: (c: string, v: string) => { filters.push((r) => String(r[c]).toLowerCase() === v.replace(/\\/g, '').toLowerCase()); return b },
    range: () => Promise.resolve(run()),
    insert: (r: Record<string, unknown> | Record<string, unknown>[]) => {
      inserted = (Array.isArray(r) ? r : [r]).map((x) => ({ id: `id${++nextId}`, created_at: new Date(nextId * 1000).toISOString(), counted_qty: null, applied_at: null, status: 'open', ...x }))
      T[table] = [...(T[table] ?? []), ...inserted]
      return b
    },
    update: (p: Record<string, unknown>) => { patch = p; return b },
    delete: () => { del = true; return b },
    single: () => Promise.resolve({ data: run().data[0] ?? null, error: null }),
    maybeSingle: () => Promise.resolve({ data: run().data[0] ?? null, error: null }),
    then: (res: (v: unknown) => void) => res(run()),
  }
  filters = []
  return b
}
const db = { from } as never

beforeEach(() => {
  nextId = 0
  erply.stock = new Map([['A1', { productId: 11, stockQty: 1000 }], ['B2', { productId: 22, stockQty: 4 }], ['C3', { productId: 33, stockQty: 9 }]])
  T = {
    bins: [{ id: 'bin-1', code: '01-01-1' }],
    categories: [{ id: 'cat-1', name: 'Tumblers' }],
    products: [
      { id: 'pA', sku: 'A1', name: 'Alpha', image_url: null, barcode: '737879071908', pick_bin_id: 'bin-1', category_id: 'cat-1', is_active: true },
      { id: 'pB', sku: 'B2', name: 'Beta', image_url: null, barcode: null, pick_bin_id: 'bin-1', category_id: 'cat-1', is_active: true },
      { id: 'pC', sku: 'C3', name: 'Gamma', image_url: null, barcode: '737879071922', pick_bin_id: null, category_id: 'cat-1', is_active: true },
      { id: 'pX', sku: 'X9', name: 'Gone', image_url: null, barcode: null, pick_bin_id: 'bin-1', category_id: 'cat-1', is_active: false },
    ],
    stock_counts: [],
    stock_count_lines: [],
  }
})

describe('startCount', () => {
  it('a bin: its active products, each with Erply stock now; same keys on every line', async () => {
    const r = await startCount(db, { binId: 'bin-1' }, 'admin@x.com')
    expect(r).toHaveProperty('id')
    expect(T.stock_counts[0]).toMatchObject({ label: '01-01-1', bin_id: 'bin-1', category_id: null, started_by: 'admin@x.com' })
    const lines = T.stock_count_lines
    expect(lines.map((l) => [l.sku, l.erply_product_id, l.snapshot_qty])).toEqual([['A1', 11, 1000], ['B2', 22, 4]])
    expect(new Set(lines.map((l) => Object.keys(l).sort().join())).size).toBe(1)
  })
  it('a category: only its products with no bin', async () => {
    await startCount(db, { categoryId: 'cat-1' }, 'admin@x.com')
    expect(T.stock_count_lines.map((l) => l.sku)).toEqual(['C3'])
    expect(T.stock_counts[0].label).toBe('Tumblers')
  })
  it('no product on two unapplied counts (its correction would reach Erply twice): any kind of start is refused', async () => {
    const { id } = (await startCount(db, { categoryId: 'cat-1' }, 'a')) as { id: string }
    expect(await startCount(db, { categoryId: 'cat-1' }, 'a')).toEqual({ error: 'Some of these products are already on the open count "Tumblers". Finish or cancel it first, then try again.' })
    expect(await startCount(db, { productIds: ['pC'], label: 'Shelf check 1' }, 'a')).toMatchObject({ error: expect.stringContaining('"Tumblers"') })
    expect(T.stock_counts).toHaveLength(1)
    // A different product is fine; once cancelled, the product is free again.
    expect(await startCount(db, { productIds: ['pA'], label: 'Plush 1' }, 'a')).toHaveProperty('id')
    await setCountStatus(db, id, 'cancelled')
    expect(await startCount(db, { productIds: ['pC'], label: 'Shelf check 1' }, 'a')).toHaveProperty('id')
  })
  it('a scan can\'t add a product that is on another open count', async () => {
    await startCount(db, { categoryId: 'cat-1' }, 'a') // holds C3
    const { id } = (await startCount(db, { binId: 'bin-1' }, 'a')) as { id: string }
    expect(await findOrAddLine(db, id, 'C3')).toEqual({ error: 'C3 is on the open count "Tumblers": count it there.' })
  })
  it('unknown bin: error, nothing created', async () => {
    expect(await startCount(db, { binId: 'nope' }, 'a')).toEqual({ error: 'Bin not found.' })
    expect(T.stock_counts).toHaveLength(0)
  })
})

describe('scanning and counting', () => {
  it('a scan finds the line by barcode or SKU; an item from elsewhere is added with its Erply stock', async () => {
    const { id } = (await startCount(db, { binId: 'bin-1' }, 'a')) as { id: string }
    const byBarcode = await findOrAddLine(db, id, '737879071908')
    expect(byBarcode).toMatchObject({ added: false })
    expect(await findOrAddLine(db, id, 'b2')).toMatchObject({ added: false })
    const added = await findOrAddLine(db, id, '737879071922')
    expect(added).toMatchObject({ added: true })
    expect(T.stock_count_lines.at(-1)).toMatchObject({ sku: 'C3', added_in_count: true, snapshot_qty: 9, erply_product_id: 33 })
    expect(await findOrAddLine(db, id, 'NOPE')).toEqual({ error: 'No product with barcode or SKU "NOPE".' })
  })
  it('saves whole numbers only, and nothing once the count is submitted', async () => {
    const { id } = (await startCount(db, { binId: 'bin-1' }, 'a')) as { id: string }
    const lineId = T.stock_count_lines[0].id as string
    expect(await saveLineCount(db, id, lineId, -1)).toEqual({ error: 'Enter a whole number, 0 or more.' })
    expect(await saveLineCount(db, id, lineId, 12)).toEqual({ ok: true })
    expect(T.stock_count_lines[0].counted_qty).toBe(12)
    expect(await setCountStatus(db, id, 'submitted')).toEqual({ ok: true })
    expect(await saveLineCount(db, id, lineId, 5)).toEqual({ error: 'This count is no longer open.' })
    // A submitted count can still be cancelled (from the review screen); not twice.
    expect(await setCountStatus(db, id, 'cancelled')).toEqual({ ok: true })
    expect(await setCountStatus(db, id, 'cancelled')).toEqual({ error: 'This count can no longer be cancelled.' })
  })
  it('loadCount shows names and photos, never Erply numbers (blind count)', async () => {
    const { id } = (await startCount(db, { binId: 'bin-1' }, 'a')) as { id: string }
    const v = await loadCount(db, id)
    expect(v?.lines.map((l) => l.name)).toEqual(['Alpha', 'Beta'])
    expect(JSON.stringify(v)).not.toContain('snapshot')
    expect(JSON.stringify(v)).not.toContain('1000')
  })
})
