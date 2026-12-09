import { describe, expect, it } from 'vitest'
import { aggregateUsual, loadUsuallyBuys, skuFromFullName, type InvoiceLineRow } from '../lib/usually-buys'
import { cartLinesFromUsual } from '../components/rep/UsuallyBuys'

// "Usually buys" on /rep/customers/[listId] (migration 0111): a customer's
// regular items from their QuickBooks invoice lines.

const line = (txn: string, date: string, sku: string | null, qty: number | string | null = 1): InvoiceLineRow => ({ txn_id: txn, txn_date: date, sku, qty })

describe('skuFromFullName', () => {
  it('takes the last ":" segment, like qb_item_directory.sku', () => {
    expect(skuFromFullName('Backpack:F286716')).toBe('F286716')
    expect(skuFromFullName('A:B: C1 ')).toBe('C1')
    expect(skuFromFullName('R200')).toBe('R200')
    expect([skuFromFullName(''), skuFromFullName(null), skuFromFullName('Group:')]).toEqual([null, null, null])
  })
})

describe('aggregateUsual', () => {
  it('ranks by how many invoices had the item, then by most recent', () => {
    const { items, invoiceCount } = aggregateUsual([
      line('T1', '2026-01-05', 'A'), line('T1', '2026-01-05', 'B'),
      line('T2', '2026-03-01', 'A'), line('T2', '2026-03-01', 'C'),
      line('T3', '2026-06-01', 'b'),
    ])
    expect(invoiceCount).toBe(3)
    expect(items.map((i) => [i.sku, i.invoices, i.lastDate])).toEqual([
      ['B', 2, '2026-06-01'], // case-insensitive: "b" and "B" are one SKU; newer than A
      ['A', 2, '2026-03-01'],
      ['C', 1, '2026-03-01'],
    ])
  })

  it('last qty is from the latest invoice, adding up repeat lines on it', () => {
    const { items } = aggregateUsual([
      line('T1', '2026-01-05', 'A', 10),
      line('T2', '2026-04-01', 'A', '2'), line('T2', '2026-04-01', 'A', 3),
    ])
    expect(items[0]).toMatchObject({ sku: 'A', invoices: 2, lastDate: '2026-04-01', lastQty: 5 })
  })

  it('lines without a SKU count toward invoices but list nothing; odd quantities are null', () => {
    const { items, invoiceCount } = aggregateUsual([line('T1', '2026-01-05', null), line('T2', '2026-01-06', 'A', 'x')])
    expect(invoiceCount).toBe(2)
    expect(items).toEqual([{ sku: 'A', invoices: 1, lastDate: '2026-01-06', lastQty: null }])
  })
})

describe('cartLinesFromUsual', () => {
  const p = (id: string, name: string) => ({ product: { id, sku: id.toUpperCase(), name, image_url: null, price_cents: 450, case_price_cents: null, stock_qty: 5 }, sku: id, invoices: 1, lastDate: '2026-01-01', lastQty: 1 })
  it('one of the default unit: a pack when the product has one, else a piece; priced by the cart later', () => {
    expect(cartLinesFromUsual([p('p1', 'Bow - 12/pk 10bx/cs cs.120'), p('p2', 'Vase')])).toEqual([
      { productId: 'p1', sku: 'P1', name: 'Bow - 12/pk 10bx/cs', priceCents: 0, imageUrl: null, qty: 12, unit: 'pack', unitSize: 12 },
      { productId: 'p2', sku: 'P2', name: 'Vase', priceCents: 0, imageUrl: null, qty: 1 },
    ])
  })
})

describe('loadUsuallyBuys', () => {
  type Rows = Record<string, Record<string, unknown>[]>
  function fakeDb(tables: Rows, errors: Record<string, { code: string }> = {}) {
    const calls: { table: string; or?: string }[] = []
    const from = (table: string) => {
      const call: { table: string; or?: string } = { table }
      calls.push(call)
      let rows = tables[table] ?? []
      const b: Record<string, unknown> = {
        select: () => b, order: () => b, limit: () => b,
        eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return b },
        or: (f: string) => {
          call.or = f
          const pats = f.split(',').map((x) => x.replace(/^sku\.ilike\./, '').replace(/\\(.)/g, '$1').toLowerCase())
          rows = rows.filter((r) => pats.includes(String(r.sku).toLowerCase()))
          return b
        },
        then: (res: (v: unknown) => void) => res(errors[table] ? { data: null, error: errors[table] } : { data: rows, error: null }),
      }
      return b
    }
    return { db: { from }, calls }
  }
  const prod = (id: string, sku: string, extra: Record<string, unknown> = {}) => ({ id, sku, name: `Item ${sku}`, image_url: null, price_cents: 100, case_price_cents: null, stock_qty: 3, is_active: true, manually_hidden: false, ...extra })

  it('matches SKUs to storefront products case-insensitively; hidden or unknown ones are counted, not listed', async () => {
    const { db, calls } = fakeDb({
      qb_invoice_lines: [
        { customer_list_id: 'L1', ...line('T1', '2026-02-01', 'F286606-WT') },
        { customer_list_id: 'L1', ...line('T2', '2026-03-01', 'F286606-WT') },
        { customer_list_id: 'L1', ...line('T2', '2026-03-01', 'HID1') },
        { customer_list_id: 'L1', ...line('T2', '2026-03-01', 'NOPE_1') },
        { customer_list_id: 'L2', ...line('T9', '2026-03-01', 'OTHER') },
      ],
      products: [prod('p1', 'F286606-Wt'), prod('p2', 'HID1', { manually_hidden: true }), prod('p3', 'NOPEX1')],
    })
    const r = await loadUsuallyBuys(db, 'L1')
    expect(r.ready).toBe(true)
    expect(r.invoiceCount).toBe(2)
    expect(r.items.map((i) => [i.product.id, i.invoices])).toEqual([['p1', 2]])
    expect(r.notInCatalog).toBe(2)
    // "_" is escaped so it can't match any character (NOPEX1).
    expect(calls.find((c) => c.table === 'products')?.or).toContain('sku.ilike.NOPE\\_1')
  })

  it('no lines for this customer: ready once any lines exist, so the section can say so', async () => {
    expect((await loadUsuallyBuys(fakeDb({ qb_invoice_lines: [{ customer_list_id: 'L2', ...line('T9', '2026-03-01', 'A') }] }).db, 'L1'))).toMatchObject({ ready: true, items: [], invoiceCount: 0 })
    expect((await loadUsuallyBuys(fakeDb({ qb_invoice_lines: [] }).db, 'L1')).ready).toBe(false)
  })

  it('before migration 0111 (no table): not ready, never throws', async () => {
    expect(await loadUsuallyBuys(fakeDb({}, { qb_invoice_lines: { code: 'PGRST205' } }).db, 'L1')).toMatchObject({ ready: false, items: [] })
  })
})
