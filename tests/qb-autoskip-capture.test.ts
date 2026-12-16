import { describe, expect, it, vi } from 'vitest'

// recordQbChanges with the auto-skip switched ON (it ships off): an old,
// never-sold new item lands in Skipped with the note; a new product and an
// old item that sold stay open; every inserted row carries the same keys.
vi.mock('@/lib/qb-autoskip', async (orig) => ({ ...(await orig<typeof import('../lib/qb-autoskip')>()), AUTO_SKIP_ENABLED: true }))
const { recordQbChanges } = await import('../lib/qb-change-capture')
const { AUTO_SKIP_NOTE } = await import('../lib/qb-autoskip')

function fakeDb(tables: Record<string, Record<string, unknown>[]>) {
  const inserted: Record<string, unknown>[] = []
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])]
    const b: Record<string, unknown> = {
      select: () => b, limit: () => b, gte: () => b,
      in: (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return b },
      eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return b },
      insert: async (r: Record<string, unknown>[]) => { inserted.push(...r); return { error: null } },
      then: (resolve: (v: unknown) => void) => resolve({ data: rows, error: null }),
    }
    return b
  }
  return { db: { from } as never, inserted }
}

describe('recordQbChanges with auto-skip on', () => {
  it('skips only the old never-sold item', async () => {
    const f = fakeDb({
      qb_item_directory: [{ qb_item_list_id: 'Z', sku: 'Z0', sales_desc: 'x', sales_price: '1', is_active: true }], // not empty
      products: [],
      qb_change_review_items: [],
      qb_invoice_lines: [{ txn_id: 't1', sku: 'OLDSOLD' }],
      shipment_lines: [],
    })
    await recordQbChanges(f.db, [
      { listId: 'J', sku: 'JUNK1', salesDesc: 'old junk', isActive: true, timeCreated: '2021-02-01T00:00:00-08:00' },
      { listId: 'N', sku: 'NEW1', salesDesc: 'new product', isActive: true, timeCreated: new Date(Date.now() - 5 * 864e5).toISOString() },
      { listId: 'S', sku: 'OLDSOLD', salesDesc: 'old but sells', isActive: true, timeCreated: '2021-02-01T00:00:00-08:00' },
    ])
    const by = Object.fromEntries(f.inserted.map((r) => [r.sku, r]))
    expect(by.JUNK1).toMatchObject({ kind: 'new_item', status: 'skipped', note: AUTO_SKIP_NOTE })
    expect(by.JUNK1.decided_at).toBeTruthy()
    expect(by.NEW1).toMatchObject({ status: 'pending', note: '', decided_at: null })
    expect(by.OLDSOLD).toMatchObject({ status: 'pending', note: '', decided_at: null })
    const keys = f.inserted.map((r) => Object.keys(r).sort().join(','))
    expect(new Set(keys).size).toBe(1)
  })

  it('no recent invoice lines (pull broken): nothing is skipped', async () => {
    const f = fakeDb({
      qb_item_directory: [{ qb_item_list_id: 'Z', sku: 'Z0', sales_desc: 'x', sales_price: '1', is_active: true }],
      products: [], qb_change_review_items: [], qb_invoice_lines: [], shipment_lines: [],
    })
    await recordQbChanges(f.db, [{ listId: 'J', sku: 'JUNK1', salesDesc: 'old junk', isActive: true, timeCreated: '2021-02-01T00:00:00-08:00' }])
    expect(f.inserted[0]).toMatchObject({ status: 'pending' })
  })
})
