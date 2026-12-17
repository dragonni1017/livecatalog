import { beforeEach, describe, expect, it } from 'vitest'
import { applyCount, loadReview, reopenCount, type ErplyStockDeps } from '../lib/stock-count-apply'

// applyCount against an in-memory Supabase and a fake Erply.
let T: Record<string, Record<string, unknown>[]>
let log: string[]
function from(table: string) {
  const filters: ((r: Record<string, unknown>) => boolean)[] = []
  let patch: Record<string, unknown> | null = null
  let inserted: Record<string, unknown>[] | null = null
  const run = () => {
    if (inserted) return { data: inserted, error: null }
    const hit = (T[table] ?? []).filter((r) => filters.every((f) => f(r)))
    if (patch) { for (const r of hit) Object.assign(r, patch); if (hit.length) log.push(`${table}:update:${Object.keys(patch).join('+')}:${hit.map((r) => r.id).join(',')}`) }
    return { data: hit, error: null }
  }
  const b: Record<string, unknown> = {
    select: () => b, order: () => b, limit: () => b,
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b },
    is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b },
    in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return b },
    insert: (r: Record<string, unknown>) => { inserted = [r]; T[table] = [...(T[table] ?? []), r]; log.push(`${table}:insert:${r.entity_label ?? ''}`); return b },
    update: (p: Record<string, unknown>) => { patch = p; return b },
    maybeSingle: () => Promise.resolve({ data: run().data[0] ?? null, error: null }),
    then: (res: (v: unknown) => void) => res(run()),
  }
  return b
}
const rpcCalls: Record<string, unknown>[] = []
const db = {
  from,
  rpc: async (_fn: string, args: Record<string, unknown>) => {
    rpcCalls.push(args)
    const p = T.products.find((x) => x.sku === args.p_sku)!
    p.stock_qty = Math.max(0, (p.stock_qty as number) + (args.p_delta as number))
    return { data: null, error: null }
  },
} as never

// Fake Erply: stock per SKU; writes change it (unless told to fail or drift).
let erplyStock: Map<string, number>
let erplyCalls: string[]
let failWriteOff = false
let drift = 0
const ids: Record<string, number> = { A1: 11, B2: 22, C3: 33, D4: 44 }
const deps: ErplyStockDeps = {
  stockByCodes: async (codes) => new Map(codes.filter((c) => erplyStock.has(c)).map((c) => [c.toUpperCase(), { productId: ids[c], stockQty: erplyStock.get(c)! }])),
  writeOff: async (items) => {
    erplyCalls.push(`writeOff:${items.map((i) => `${i.productId}-${i.removeQty}`).join(',')}`)
    if (failWriteOff) throw new Error('Erply 1012')
    for (const i of items) { const sku = Object.keys(ids).find((k) => ids[k] === i.productId)!; erplyStock.set(sku, erplyStock.get(sku)! - i.removeQty + drift) }
  },
  register: async (items) => {
    erplyCalls.push(`register:${items.map((i) => `${i.productId}+${i.addQty}`).join(',')}`)
    for (const i of items) { const sku = Object.keys(ids).find((k) => ids[k] === i.productId)!; erplyStock.set(sku, erplyStock.get(sku)! + i.addQty) }
  },
}

beforeEach(() => {
  log = []; erplyCalls = []; rpcCalls.length = 0; failWriteOff = false; drift = 0
  // A1: Erply 1000 when opened, 998 now (2 sold at the register mid-count), counted 12.
  erplyStock = new Map([['A1', 998], ['B2', 5], ['C3', 9], ['D4', 3]])
  T = {
    stock_counts: [{ id: 'c1', label: 'Tumblers', status: 'submitted', started_by: 'a', started_at: 'x', applied_by: null, applied_at: null }],
    stock_count_lines: [
      { id: 'l1', count_id: 'c1', product_id: 'pA', sku: 'A1', erply_product_id: 11, snapshot_qty: 1000, counted_qty: 12, applied_at: null, added_in_count: false, result: null },
      { id: 'l2', count_id: 'c1', product_id: 'pB', sku: 'B2', erply_product_id: 22, snapshot_qty: 5, counted_qty: 9, applied_at: null, added_in_count: false, result: null },
      { id: 'l3', count_id: 'c1', product_id: 'pC', sku: 'C3', erply_product_id: 33, snapshot_qty: 9, counted_qty: 9, applied_at: null, added_in_count: false, result: null },
      { id: 'l4', count_id: 'c1', product_id: 'pD', sku: 'D4', erply_product_id: 44, snapshot_qty: 3, counted_qty: null, applied_at: null, added_in_count: false, result: null },
    ],
    products: [{ id: 'pA', sku: 'A1', name: 'Alpha', stock_qty: 1000 }, { id: 'pB', sku: 'B2', name: 'Beta', stock_qty: 5 }, { id: 'pC', sku: 'C3', name: 'Gamma', stock_qty: 9 }, { id: 'pD', sku: 'D4', name: 'Delta', stock_qty: 3 }],
    audit_log: [],
  }
})
const line = (id: string) => T.stock_count_lines.find((l) => l.id === id)!

describe('applyCount', () => {
  it('removes 988 and adds 4 in Erply; register sales mid-count are kept; catalog mirrored', async () => {
    const r = await applyCount(db, 'c1', 'admin@x.com', deps)
    expect(r).toMatchObject({ ok: true, applied: 2, unchanged: 1, skipped: [{ sku: 'D4', reason: 'not counted' }], problems: [] })
    expect(erplyCalls).toEqual(['writeOff:11-988', 'register:22+4'])
    expect(erplyStock.get('A1')).toBe(10) // counted 12, minus the 2 sold after the snapshot
    expect(erplyStock.get('B2')).toBe(9)
    expect(erplyStock.get('D4')).toBe(3) // not counted: untouched
    expect([line('l1').result, line('l2').result, line('l3').result, line('l4').result]).toEqual(['ok', 'ok', 'ok (no change)', null])
    expect(T.products.find((p) => p.id === 'pA')!.stock_qty).toBe(10)
    expect(rpcCalls[0]).toMatchObject({ p_sku: 'A1', p_delta: -990, p_reason: 'stock count Tumblers', p_changed_by_email: 'admin@x.com' })
    expect(T.stock_counts[0]).toMatchObject({ status: 'applied', applied_by: 'admin@x.com' })
    // A1's audit row before A1's line is marked sent.
    expect(log.indexOf('audit_log:insert:A1')).toBeGreaterThan(-1)
    expect(log.indexOf('audit_log:insert:A1')).toBeLessThan(log.findIndex((l) => l.startsWith('stock_count_lines:update:applied_at') && l.endsWith(':l1')))
  })
  it('a second Apply is refused; Erply is not called again', async () => {
    await applyCount(db, 'c1', 'a', deps)
    erplyCalls = []
    expect(await applyCount(db, 'c1', 'a', deps)).toEqual({ error: 'Only a submitted count can be applied (already applied, or reopened).' })
    expect(erplyCalls).toEqual([])
  })
  it('an Erply error: the line is flagged "check Erply" and not retried; additions still go', async () => {
    failWriteOff = true
    const r = await applyCount(db, 'c1', 'a', deps)
    expect(r).toMatchObject({ ok: false })
    expect(line('l1').result).toMatch(/write-off failed.*Check Erply before recounting \(not retried\)/)
    expect(line('l1').applied_at).toBeTruthy() // marked sent: never resent
    expect(line('l2').result).toBe('ok')
  })
  it('something else moved Erply in between: reported, not retried', async () => {
    drift = -1
    const r = await applyCount(db, 'c1', 'a', deps)
    expect(line('l1').result).toBe('sent; Erply reads 9, expected 10 (something else moved it)')
    expect((r as { problems: unknown[] }).problems).toHaveLength(1)
  })
})

describe('review helpers', () => {
  it('loadReview: Erply had, counted, change and flags', async () => {
    const v = await loadReview(db, 'c1')
    expect(v?.lines.map((l) => [l.sku, l.snapshot_qty, l.counted_qty, l.change, l.flag])).toEqual([
      ['A1', 1000, 12, -988, 'fake_stock'], ['B2', 5, 9, 4, null], ['C3', 9, 9, 0, null], ['D4', 3, null, null, null],
    ])
  })
  it('reopen: only a submitted count', async () => {
    expect(await reopenCount(db, 'c1')).toEqual({ ok: true })
    expect(T.stock_counts[0].status).toBe('open')
    expect(await reopenCount(db, 'c1')).toEqual({ error: 'Only a submitted count can be reopened.' })
  })
})
