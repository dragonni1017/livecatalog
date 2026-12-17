import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { orderWriteOffLines, writeOffOrderInErply, type OrderErplyDeps } from '../lib/order-erply-stock'

let audits: Record<string, unknown>[]
let items: { sku: string; qty: number }[]
const db = {
  from: (table: string) => {
    const b: Record<string, unknown> = {
      select: () => b,
      eq: () => Promise.resolve({ data: table === 'order_items' ? items : [], error: null }),
      insert: (r: Record<string, unknown>) => { audits.push(r); return Promise.resolve({ error: null }) },
    }
    return b
  },
} as never

let calls: string[]
const deps = (o: Partial<OrderErplyDeps> = {}): OrderErplyDeps => ({
  stockByCodes: async (codes) => new Map(codes.filter((c) => c.toUpperCase() !== 'NOPE').map((c) => [c.toUpperCase(), { productId: c.toUpperCase() === 'A1' ? 11 : 22, stockQty: 50 }])),
  writeOff: async (lines, reason) => { calls.push(`writeOff(reason ${reason}): ${lines.map((l) => `${l.productId}-${l.removeQty}`).join(',')}`) },
  reasonId: async () => 7,
  ...o,
})

beforeEach(() => { audits = []; calls = []; items = [{ sku: 'A1', qty: 24 }, { sku: 'a1', qty: 6 }, { sku: 'B2', qty: 12 }, { sku: 'NOPE', qty: 3 }] })
afterEach(() => vi.unstubAllEnvs())

describe('orderWriteOffLines', () => {
  it('pieces per Erply product (same SKU twice = one line); missing ones listed', () => {
    const r = orderWriteOffLines(items, new Map([['A1', { productId: 11 }], ['B2', { productId: 22 }]]))
    expect(r.lines).toEqual([{ sku: 'A1', productId: 11, qty: 30 }, { sku: 'B2', productId: 22, qty: 12 }])
    expect(r.notInErply).toEqual(['NOPE'])
  })
})

describe('writeOffOrderInErply', () => {
  it('writes the order off Erply with the shipment reason; audit row first', async () => {
    const r = await writeOffOrderInErply(db, 'o1', 'ORD-2026-0099', 'boss@x.com', deps())
    expect(r).toMatchObject({ status: 'written', written: [{ sku: 'A1', qty: 30 }, { sku: 'B2', qty: 12 }], notInErply: ['NOPE'] })
    expect(calls).toEqual(['writeOff(reason 7): 11-30,22-12'])
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ action: 'order_erply_stock_written', entity_label: 'ORD-2026-0099', performed_by: 'boss@x.com' })
    expect(String(audits[0].new_value)).toContain('A1 -30 (Erply had 50)')
    expect(String(audits[0].new_value)).toContain('not in Erply: NOPE')
  })
  it('an Erply error: recorded to check by hand, not retried, never thrown', async () => {
    const r = await writeOffOrderInErply(db, 'o1', 'ORD-1', 'a', deps({ writeOff: async () => { calls.push('x'); throw new Error('Erply 1012') } }))
    expect(r).toMatchObject({ status: 'failed', error: 'Erply 1012' })
    expect(calls).toEqual(['x'])
    expect(audits.map((a) => a.action)).toEqual(['order_erply_stock_written', 'order_erply_stock_failed'])
  })
  it('no line in Erply: nothing sent, noted', async () => {
    items = [{ sku: 'NOPE', qty: 1 }]
    expect(await writeOffOrderInErply(db, 'o1', 'ORD-1', 'a', deps())).toMatchObject({ status: 'nothing', notInErply: ['NOPE'] })
    expect(calls).toEqual([])
    expect(audits[0].action).toBe('order_erply_stock_skipped')
  })
  it('ORDER_ERPLY_WRITEOFF=off: does nothing', async () => {
    vi.stubEnv('ORDER_ERPLY_WRITEOFF', 'off')
    expect((await writeOffOrderInErply(db, 'o1', 'ORD-1', 'a', deps())).status).toBe('off')
    expect(calls).toEqual([])
  })
})

describe('writeOffReasonId', () => {
  afterEach(() => vi.unstubAllGlobals())
  const stub = (names: string[]) => {
    vi.stubEnv('ERPLY_CLIENT_CODE', '123456'); vi.stubEnv('ERPLY_USERNAME', 'u'); vi.stubEnv('ERPLY_PASSWORD', 'p')
    vi.stubGlobal('fetch', async (_u: string, init: { body: URLSearchParams }) => {
      const p = Object.fromEntries(new URLSearchParams(init.body))
      const records = p.request === 'verifyUser' ? [{ sessionKey: 'sk' }] : names.map((n, i) => ({ reasonID: i + 1, name: n }))
      return { ok: true, json: async () => ({ status: { responseStatus: 'ok' }, records }) }
    })
  }
  it('uses the reason named "Wholesale shipment" once it exists, else the fallback', async () => {
    vi.resetModules()
    stub(['samples', 'depreciation', 'broken items', 'warehouse leftovers'])
    const a = await import('../lib/erply')
    expect(await a.writeOffReasonId(a.ORDER_SHIPMENT_REASON_NAME, a.ORDER_SHIPMENT_FALLBACK_REASON_ID)).toBe(4)
    vi.resetModules()
    stub(['samples', 'depreciation', 'broken items', 'warehouse leftovers', 'Data correction', 'Wholesale Shipment'])
    const b = await import('../lib/erply')
    expect(await b.writeOffReasonId(b.ORDER_SHIPMENT_REASON_NAME, b.ORDER_SHIPMENT_FALLBACK_REASON_ID)).toBe(6)
  })
})
