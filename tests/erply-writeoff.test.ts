import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// saveInventoryWriteOff against a stubbed Erply: the right request, warehouse
// and reason, 50 lines per call, zero quantities dropped.
const calls: Record<string, string>[] = []
beforeEach(() => {
  calls.length = 0
  vi.stubEnv('ERPLY_CLIENT_CODE', '123456')
  vi.stubEnv('ERPLY_USERNAME', 'u')
  vi.stubEnv('ERPLY_PASSWORD', 'p')
  vi.stubGlobal('fetch', async (_url: string, init: { body: URLSearchParams }) => {
    const p = Object.fromEntries(new URLSearchParams(init.body))
    calls.push(p)
    const records = p.request === 'verifyUser' ? [{ sessionKey: 'sk' }] : [{ inventoryWriteOffID: 1 }]
    return { ok: true, json: async () => ({ status: { responseStatus: 'ok' }, records }) }
  })
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('saveInventoryWriteOff', () => {
  it('one call per 50 lines, warehouse 1, the stock-count reason, zero lines dropped', async () => {
    const { saveInventoryWriteOff, STOCK_COUNT_WRITEOFF_REASON_ID } = await import('../lib/erply')
    const items = Array.from({ length: 51 }, (_, i) => ({ productId: 1000 + i, removeQty: i === 0 ? 0 : 5 }))
    expect(await saveInventoryWriteOff(items)).toEqual({ batches: 1 }) // 50 real lines: the zero one is dropped
    const w = calls.filter((c) => c.request === 'saveInventoryWriteOff')
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({ sessionKey: 'sk', warehouseID: '1', reasonID: String(STOCK_COUNT_WRITEOFF_REASON_ID), productID1: '1001', amount1: '5' })
    expect(w[0].productID50).toBe('1050')
    expect(w[0].productID51).toBeUndefined()
  })
  it('nothing to remove: no call to Erply', async () => {
    const { saveInventoryWriteOff } = await import('../lib/erply')
    expect(await saveInventoryWriteOff([{ productId: 1, removeQty: 0 }])).toEqual({ batches: 0 })
    expect(calls.filter((c) => c.request === 'saveInventoryWriteOff')).toHaveLength(0)
  })
})
