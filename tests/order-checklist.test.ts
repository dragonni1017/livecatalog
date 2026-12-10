import { describe, expect, it } from 'vitest'
import { buildChecklist, loadChecklistInput, median, type ChecklistInput } from '../lib/order-checklist'

// "Before converting" checklist on the admin order page (lib/order-checklist.ts).

const base: ChecklistInput = {
  subtotalCents: 50_000,
  priorWebsiteOrders: 2,
  invoices: { count: 6, medianCents: 40_000 },
  qb: { kind: 'linked', name: 'Pat Florist' },
  shortLines: [],
  cert: { status: 'verified', expires_on: '2099-01-01', state: 'CA' },
  shipState: 'ca',
  hold: { held: false, needsApproval: false, approvedBy: null },
  promoCode: null,
}
const levels = (i: ChecklistInput) => Object.fromEntries(buildChecklist(i).map((c) => [c.key, c.level]))
const row = (i: ChecklistInput, key: string) => buildChecklist(i).find((c) => c.key === key)

describe('median', () => {
  it('odd, even, empty', () => {
    expect(median([5, 1, 3])).toBe(3)
    expect(median([4, 1, 3, 2])).toBe(3)
    expect(median([])).toBeNull()
  })
})

describe('buildChecklist', () => {
  it('a normal returning order is all green', () => {
    expect(levels(base)).toEqual({ customer: 'ok', size: 'ok', stock: 'ok', cert: 'ok', qb: 'ok' })
  })

  it('new customer: flagged, no size row', () => {
    const l = levels({ ...base, priorWebsiteOrders: 0, invoices: null, qb: { kind: 'new', lookupName: 'Pat Florist' } })
    expect(l.customer).toBe('warn')
    expect(l.size).toBeUndefined()
    expect(l.qb).toBe('warn')
    expect(row({ ...base, qb: { kind: 'new', lookupName: 'Pat Florist' } }, 'qb')?.detail).toContain('creates a new customer')
  })

  it('known in QuickBooks but no recent invoices: a note, not a new customer', () => {
    expect(row({ ...base, priorWebsiteOrders: 0, invoices: { count: 0, medianCents: null }, qb: { kind: 'auto', name: 'Pat' } }, 'customer')).toMatchObject({ level: 'info', title: 'Existing QuickBooks customer' })
  })

  it('bigger than usual only above 3x the median, and only with 3+ invoices', () => {
    expect(row({ ...base, subtotalCents: 120_001 }, 'size')).toMatchObject({ level: 'warn', title: 'Bigger than usual' })
    expect(row({ ...base, subtotalCents: 120_000 }, 'size')?.level).toBe('ok')
    expect(row({ ...base, subtotalCents: 999_999, invoices: { count: 2, medianCents: 1000 } }, 'size')?.level).toBe('info')
  })

  it('stock, certificate and QuickBooks review flags', () => {
    expect(row({ ...base, shortLines: [{ sku: 'A1', qty: 24, stock: 10 }] }, 'stock')).toMatchObject({ level: 'warn', title: '1 item over current stock' })
    expect(row({ ...base, cert: null }, 'cert')?.level).toBe('info')
    expect(row({ ...base, cert: { ...base.cert!, status: 'pending' } }, 'cert')).toMatchObject({ level: 'warn', title: 'Resale certificate: Pending review' })
    expect(row({ ...base, cert: { ...base.cert!, expires_on: '2020-01-01' } }, 'cert')?.title).toBe('Resale certificate: Expired')
    expect(row({ ...base, shipState: 'NV' }, 'cert')?.title).toBe('Resale certificate is for another state')
    expect(row({ ...base, qb: { kind: 'review', name: 'Pat Florists', candidates: null } }, 'qb')?.level).toBe('warn')
    expect(row({ ...base, qb: { kind: 'review', name: 'X', candidates: 3 } }, 'qb')?.detail).toContain('3 QuickBooks customers')
    expect(row({ ...base, qb: { kind: 'unknown' } }, 'qb')).toBeUndefined()
  })

  it('manager hold and promo code', () => {
    expect(row({ ...base, hold: { held: true, needsApproval: true, approvedBy: null } }, 'prices')?.level).toBe('warn')
    expect(row({ ...base, hold: { held: false, needsApproval: true, approvedBy: 'boss@x.com' } }, 'prices')).toMatchObject({ level: 'ok', detail: 'By boss@x.com.' })
    expect(row({ ...base, promoCode: 'SPRING' }, 'promo')).toMatchObject({ level: 'info', title: 'Promo code SPRING applied' })
  })
})

describe('loadChecklistInput', () => {
  type Rows = Record<string, Record<string, unknown>[]>
  function fakeDb(tables: Rows, rpcRow: Record<string, unknown> | null) {
    const calls: string[] = []
    const from = (table: string) => {
      let rows = tables[table] ?? []
      const b: Record<string, unknown> = {
        select: () => b, limit: () => b,
        eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return b },
        neq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] !== v); return b },
        is: (k: string) => { rows = rows.filter((r) => r[k] == null); return b },
        gte: (k: string, v: string) => { rows = rows.filter((r) => String(r[k]) >= v); return b },
        in: (k: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[k])); return b },
        ilike: (k: string, v: string) => { const w = v.replace(/\\(.)/g, '$1').toLowerCase(); rows = rows.filter((r) => String(r[k] ?? '').toLowerCase() === w); return b },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (res: (v: unknown) => void) => res({ data: rows, error: null }),
      }
      return b
    }
    const rpc = (fn: string) => { calls.push(fn); return { maybeSingle: async () => ({ data: rpcRow, error: null }) } }
    return { db: { from, rpc }, calls }
  }
  const order = { id: 'o1', customer_email: 'Pat@X.com', customer_name: 'Pat', customer_company: 'Pat Florist', subtotal_cents: 90_000, ship_state: 'CA', promo_code: null }
  const hold = { held: false, needsApproval: false, approvedBy: null }
  const NOW = new Date('2026-12-10T12:00:00Z')

  it('uses the exact match like the sync does, last-12-month invoices, other non-dismissed orders, current stock', async () => {
    const { db } = fakeDb({
      order_requests: [
        { id: 'o1', customer_email: 'pat@x.com', dismissed_at: null },
        { id: 'o0', customer_email: 'PAT@x.com', dismissed_at: null },
        { id: 'oX', customer_email: 'pat@x.com', dismissed_at: '2026-01-01' },
      ],
      qb_invoices: [
        { customer_list_id: 'L1', txn_date: '2026-11-01', subtotal_cents: 10_000 },
        { customer_list_id: 'L1', txn_date: '2026-06-01', subtotal_cents: 30_000 },
        { customer_list_id: 'L1', txn_date: '2026-02-01', subtotal_cents: 20_000 },
        { customer_list_id: 'L1', txn_date: '2025-01-01', subtotal_cents: 99_999 },
        { customer_list_id: 'L2', txn_date: '2026-11-01', subtotal_cents: 1 },
      ],
      products: [{ sku: 'A1', stock_qty: 10 }, { sku: 'B2', stock_qty: 500 }],
    }, { tier: 'email', qb_customer_list_id: 'L1', matched_name: 'Pat Florist', score: 1, candidate_count: 1 })
    const input = await loadChecklistInput(db, order, [{ sku: 'A1', qty: 12 }, { sku: 'A1', qty: 12 }, { sku: 'B2', qty: 5 }, { sku: 'GONE', qty: 1 }], hold, null, NOW)
    expect(input.priorWebsiteOrders).toBe(1)
    expect(input.qb).toEqual({ kind: 'auto', name: 'Pat Florist' })
    expect(input.invoices).toEqual({ count: 3, medianCents: 20_000 })
    expect(input.shortLines).toEqual([{ sku: 'A1', qty: 24, stock: 10 }])
    expect(row(input, 'size')?.level).toBe('warn') // 900 vs typical 200
  })

  it('an existing link wins and skips the match function; no match at all is "new"', async () => {
    const linked = fakeDb({ qb_customer_links: [{ email: 'pat@x.com', qb_customer_list_id: 'L1', qb_customer_full_name: 'Pat F' }] }, null)
    expect((await loadChecklistInput(linked.db, order, [], hold, null, NOW)).qb).toEqual({ kind: 'linked', name: 'Pat F' })
    expect(linked.calls).toEqual([])
    const none = fakeDb({}, null)
    expect((await loadChecklistInput(none.db, order, [], hold, null, NOW)).qb).toEqual({ kind: 'new', lookupName: 'Pat Florist' })
  })
})
