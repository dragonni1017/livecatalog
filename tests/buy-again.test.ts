import { describe, expect, it } from 'vitest'
import { loadBuyAgain, qbCustomerForEmail } from '../lib/buy-again'

// "Buy again" on /my-orders: a buyer's regular items from QuickBooks invoice
// lines (only when the email ties to exactly one customer) plus their own
// website orders.

type Rows = Record<string, Record<string, unknown>[]>
function fakeDb(tables: Rows, errors: Record<string, { code: string }> = {}) {
  const from = (table: string) => {
    let rows = tables[table] ?? []
    const b: Record<string, unknown> = {
      select: () => b, order: () => b, limit: () => b,
      eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return b },
      ilike: (k: string, v: string) => {
        const want = v.replace(/\\(.)/g, '$1').toLowerCase()
        rows = rows.filter((r) => String(r[k] ?? '').toLowerCase() === want)
        return b
      },
      in: (k: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[k])); return b },
      or: (f: string) => {
        const pats = f.split(',').map((x) => x.replace(/^sku\.ilike\./, '').replace(/\\(.)/g, '$1').toLowerCase())
        rows = rows.filter((r) => pats.includes(String(r.sku).toLowerCase()))
        return b
      },
      then: (res: (v: unknown) => void) => res(errors[table] ? { data: null, error: errors[table] } : { data: rows, error: null }),
    }
    return b
  }
  return { from }
}

const prod = (id: string, sku: string, extra: Record<string, unknown> = {}) => ({ id, sku, name: `Item ${sku}`, image_url: null, price_cents: 100, case_price_cents: null, stock_qty: 3, is_active: true, manually_hidden: false, ...extra })
const inv = (list: string, txn: string, date: string, sku: string) => ({ customer_list_id: list, txn_id: txn, txn_date: date, sku, qty: 5 })

describe('qbCustomerForEmail', () => {
  it('a link wins; otherwise the directory email must name exactly one customer', async () => {
    const db = fakeDb({
      qb_customer_links: [{ email: 'linked@x.com', qb_customer_list_id: 'L9' }],
      qb_customer_directory: [
        { qb_customer_list_id: 'L1', email: 'Solo@X.com' },
        { qb_customer_list_id: 'L2', email: 'shared@x.com' },
        { qb_customer_list_id: 'L3', email: 'shared@x.com' },
        { qb_customer_list_id: 'L4', email: 'linked@x.com' },
      ],
    })
    expect(await qbCustomerForEmail(db, 'linked@x.com')).toBe('L9')
    expect(await qbCustomerForEmail(db, 'solo@x.com')).toBe('L1')
    expect(await qbCustomerForEmail(db, 'shared@x.com')).toBeNull()
    expect(await qbCustomerForEmail(db, 'nobody@x.com')).toBeNull()
  })
})

describe('loadBuyAgain', () => {
  const base = {
    qb_customer_directory: [{ qb_customer_list_id: 'L1', email: 'buyer@x.com' }],
    qb_invoice_lines: [
      inv('L1', 'T1', '2026-03-01', 'A'), inv('L1', 'T2', '2026-05-01', 'A'), inv('L1', 'T2', '2026-05-01', 'HID'),
      inv('L2', 'T9', '2026-06-01', 'OTHER'),
    ],
    order_requests: [
      { id: 'o1', customer_email: 'buyer@x.com', status: 'new', created_at: '2026-11-20T10:00:00Z' },
      { id: 'o2', customer_email: 'buyer@x.com', status: 'lost', created_at: '2026-11-21T10:00:00Z' },
      { id: 'o3', customer_email: 'buyer@x.com', status: 'converted', created_at: '2026-04-01T10:00:00Z' },
      { id: 'o4', customer_email: 'someone@x.com', status: 'new', created_at: '2026-11-22T10:00:00Z' },
    ],
    order_items: [
      { order_id: 'o1', sku: 'B' }, { order_id: 'o1', sku: 'a' },
      { order_id: 'o2', sku: 'LOSTONLY' },
      { order_id: 'o3', sku: 'A' },
      { order_id: 'o4', sku: 'OTHER' },
    ],
    products: [prod('pA', 'A'), prod('pB', 'B'), prod('pH', 'HID', { manually_hidden: true }), prod('pL', 'LOSTONLY'), prod('pO', 'OTHER')],
  }

  it('merges invoices and open website orders, most often first; skips hidden, closed and other people’s', async () => {
    const r = await loadBuyAgain(fakeDb(base), 'buyer@x.com', { emailConfirmed: true })
    // A: T1, T2 and website o1 (o3 is confirmed, so it is already a QuickBooks invoice).
    expect(r.map((i) => [i.product.id, i.times, i.lastDate])).toEqual([['pA', 3, '2026-11-20'], ['pB', 1, '2026-11-20']])
    expect(r[0]).not.toHaveProperty('lastQty')
  })

  it('an unconfirmed email gets website orders only, confirmed ones included', async () => {
    const r = await loadBuyAgain(fakeDb(base), 'buyer@x.com', { emailConfirmed: false })
    expect(r.map((i) => [i.product.id, i.times])).toEqual([['pA', 2], ['pB', 1]])
  })

  it('a shared email gets no QuickBooks history', async () => {
    const db = fakeDb({ ...base, qb_customer_directory: [...base.qb_customer_directory, { qb_customer_list_id: 'L2', email: 'buyer@x.com' }] })
    expect((await loadBuyAgain(db, 'buyer@x.com', { emailConfirmed: true })).map((i) => i.product.id)).toEqual(['pA', 'pB'])
    expect((await loadBuyAgain(db, 'buyer@x.com', { emailConfirmed: true }))[0].times).toBe(2)
  })

  it('no invoice table yet: website orders still count; nothing at all is empty, never throws', async () => {
    const r = await loadBuyAgain(fakeDb(base, { qb_invoice_lines: { code: 'PGRST205' } }), 'buyer@x.com', { emailConfirmed: true })
    expect(r.map((i) => i.product.id)).toEqual(['pA', 'pB'])
    expect(await loadBuyAgain(fakeDb({}), 'new@x.com', { emailConfirmed: true })).toEqual([])
    expect(await loadBuyAgain(fakeDb({}), '  ', { emailConfirmed: true })).toEqual([])
  })
})
