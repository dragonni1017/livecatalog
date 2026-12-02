import { describe, expect, it } from 'vitest'
import { recordQbChanges } from '../lib/qb-change-capture'

// recordQbChanges against an in-memory stand-in: new changes are inserted, an
// open row moves to the newest value, and a price changed back before review
// is closed as skipped.
function fakeDb(tables: Record<string, Record<string, unknown>[]>) {
  const inserted: Record<string, unknown>[] = []
  const updated: { id: unknown; patch: Record<string, unknown> }[] = []
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])]
    let patch: Record<string, unknown> | null = null
    const b: Record<string, unknown> = {
      select: () => b,
      limit: () => b,
      in: (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return b },
      eq: (c: string, v: unknown) => { if (patch) updated.push({ id: v, patch }); rows = rows.filter((r) => r[c] === v); return b },
      update: (p: Record<string, unknown>) => { patch = p; return b },
      insert: async (r: Record<string, unknown>[]) => { inserted.push(...r); return { error: null } },
      then: (resolve: (v: unknown) => void) => resolve({ data: rows, error: null }),
    }
    return b
  }
  return { db: { from } as never, inserted, updated }
}

describe('recordQbChanges', () => {
  it('inserts new changes linked to the catalog product, updates open ones, closes reverted ones', async () => {
    const f = fakeDb({
      qb_item_directory: [
        { qb_item_list_id: 'A', sku: 'A1', sales_desc: 'Bow', sales_price: '4.10', is_active: true },
        { qb_item_list_id: 'B', sku: 'B1', sales_desc: 'Box', sales_price: '2.00', is_active: true },
        { qb_item_list_id: 'C', sku: 'C1', sales_desc: 'Cup', sales_price: '3.00', is_active: true },
      ],
      products: [{ id: 'pA', sku: 'A1' }],
      qb_change_review_items: [
        { id: 'open-B', qb_item_list_id: 'B', kind: 'price', status: 'pending', old_value: '1.50', old_case_cents: 150 },
        { id: 'open-C', qb_item_list_id: 'C', kind: 'price', status: 'flagged', old_value: '3.50', old_case_cents: 350 },
      ],
    })
    const n = await recordQbChanges(f.db, [
      { listId: 'A', sku: 'A1', salesDesc: 'Bow', salesPrice: 4.5, isActive: true }, // new price change
      { listId: 'B', sku: 'B1', salesDesc: 'Box', salesPrice: 2.25, isActive: true }, // open row moves on
      { listId: 'C', sku: 'C1', salesDesc: 'Cup', salesPrice: 3.5, isActive: true }, // back to the reviewed row's old price
    ])
    expect(n).toBe(3)
    expect(f.inserted).toEqual([expect.objectContaining({ qb_item_list_id: 'A', kind: 'price', old_case_cents: 410, new_case_cents: 450, product_id: 'pA' })])
    expect(f.updated).toContainEqual({ id: 'open-B', patch: expect.objectContaining({ new_case_cents: 225 }) })
    expect(f.updated).toContainEqual({ id: 'open-C', patch: expect.objectContaining({ status: 'skipped', new_case_cents: 350 }) })
  })

  it('nothing changed: writes nothing', async () => {
    const f = fakeDb({ qb_item_directory: [{ qb_item_list_id: 'A', sku: 'A1', sales_desc: 'Bow', sales_price: '4.10', is_active: true }] })
    expect(await recordQbChanges(f.db, [{ listId: 'A', sku: 'A1', salesDesc: 'Bow', salesPrice: 4.1, isActive: true }])).toBe(0)
    expect(f.inserted).toEqual([])
  })
})
