import { describe, expect, it } from 'vitest'
import { daysPastDue, invoiceAccess, loadCustomerInvoice, summarizeInvoices, type InvoiceRow } from '../lib/customer-invoices'

// In-memory Supabase with eq / ilike / in / order / limit / maybeSingle.
function fakeDb(T: Record<string, Record<string, unknown>[]>) {
  return {
    from: (table: string) => {
      const filters: ((r: Record<string, unknown>) => boolean)[] = []
      const rows = () => (T[table] ?? []).filter((r) => filters.every((f) => f(r)))
      const b: Record<string, unknown> = {
        select: () => b, order: () => b,
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b },
        ilike: (c: string, v: string) => { filters.push((r) => String(r[c] ?? '').toLowerCase() === v.replace(/\\/g, '').toLowerCase()); return b },
        in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return b },
        limit: () => b,
        maybeSingle: () => Promise.resolve({ data: rows()[0] ?? null, error: null }),
        then: (res: (v: unknown) => void) => res({ data: rows(), error: null }),
      }
      return b
    },
  }
}
const user = (email: string, confirmed = true) => ({ email, email_confirmed_at: confirmed ? '2026-01-01' : null }) as never

describe('invoiceAccess (privacy)', () => {
  const db = fakeDb({
    qb_customer_links: [{ email: 'linked@shop.com', qb_customer_list_id: 'L-LINK' }],
    qb_customer_directory: [
      { qb_customer_list_id: 'L1', email: 'one@shop.com', full_name: 'Shop One', company_name: 'Shop One LLC' },
      { qb_customer_list_id: 'L2', email: 'shared@ap.com', full_name: 'Shop Two', company_name: null },
      { qb_customer_list_id: 'L3', email: 'shared@ap.com', full_name: 'Shop Three', company_name: null },
      { qb_customer_list_id: 'L-LINK', email: null, full_name: 'Linked Co', company_name: null },
    ],
  })
  it('not signed in / unconfirmed email: no access', async () => {
    expect(await invoiceAccess(db, null, true)).toEqual({ ok: false, reason: 'signin' })
    expect(await invoiceAccess(db, user('one@shop.com', false), true)).toEqual({ ok: false, reason: 'unconfirmed' })
  })
  it('an email shared by two QuickBooks customers: no access (never a guess)', async () => {
    expect(await invoiceAccess(db, user('shared@ap.com'), true)).toEqual({ ok: false, reason: 'unmatched' })
    expect(await invoiceAccess(db, user('nobody@x.com'), true)).toEqual({ ok: false, reason: 'unmatched' })
  })
  it('a unique directory email, or an explicit link: that customer', async () => {
    expect(await invoiceAccess(db, user('ONE@shop.com'), true)).toEqual({ ok: true, listId: 'L1', customerName: 'Shop One LLC' })
    expect(await invoiceAccess(db, user('linked@shop.com'), true)).toEqual({ ok: true, listId: 'L-LINK', customerName: 'Linked Co' })
  })
  it('switched off (INVOICES_ENABLED false): nobody gets data, whatever the match', async () => {
    expect(await invoiceAccess(db, user('ONE@shop.com'), false)).toEqual({ ok: false, reason: 'paused' })
  })
  it('ships OFF until the office confirms the QuickBooks balances', async () => {
    const { INVOICES_ENABLED } = await import('../lib/customer-invoices')
    expect(INVOICES_ENABLED).toBe(false)
  })
})

describe('loadCustomerInvoice (scoped)', () => {
  const db = fakeDb({
    qb_invoices: [{ txn_id: 'T-MINE', customer_list_id: 'L1', ref_number: '1001', txn_date: '2026-11-01' }, { txn_id: 'T-THEIRS', customer_list_id: 'L2', ref_number: '2002', txn_date: '2026-11-01' }],
    qb_invoice_lines: [{ txn_id: 'T-MINE', customer_list_id: 'L1', line_no: 1, sku: 'A1', item_full_name: 'Toys:A1', qty: 24, amount_cents: 4800 }],
    products: [{ sku: 'A1', name: 'Alpha Bear' }],
  })
  it('my invoice, with lines and product names', async () => {
    const r = await loadCustomerInvoice(db, 'L1', 'T-MINE')
    expect(r?.invoice.ref_number).toBe('1001')
    expect(r?.lines).toEqual([{ lineNo: 1, sku: 'A1', name: 'Alpha Bear', qty: 24, amountCents: 4800 }])
  })
  it("someone else's invoice by its id: nothing", async () => {
    expect(await loadCustomerInvoice(db, 'L1', 'T-THEIRS')).toBeNull()
  })
})

describe('summarizeInvoices', () => {
  const row = (txn: string, o: Partial<InvoiceRow>): InvoiceRow => ({ txn_id: txn, ref_number: txn, txn_date: '2026-10-01', due_date: null, subtotal_cents: 10000, balance_cents: 10000, is_paid: false, terms: null, po_number: null, ...o })
  const today = '2026-12-17'
  const s = summarizeInvoices([
    row('CUR', { due_date: '2026-12-31', balance_cents: 5000 }),             // not due yet
    row('L10', { due_date: '2026-12-07', balance_cents: 2000 }),             // 10 days late
    row('L45', { due_date: '2026-11-02', balance_cents: 3000 }),             // 45 days late
    row('L100', { due_date: '2026-09-08', balance_cents: 4000 }),            // 100 days late
    row('PAID', { is_paid: true, balance_cents: 0, txn_date: '2026-11-20' }),
    row('OLD', { is_paid: null, balance_cents: null }),                      // before details: not open
  ], today)
  it('open (by due date), paid, totals and overdue', () => {
    expect(s.open.map((r) => r.txn_id)).toEqual(['L100', 'L45', 'L10', 'CUR'])
    expect(s.paid.map((r) => r.txn_id)).toEqual(['PAID'])
    expect([s.totalOwedCents, s.overdueCents, s.overdueCount]).toEqual([14000, 9000, 3])
  })
  it('aging buckets by days past due', () => {
    expect(s.aging).toEqual({ current: 5000, d1_30: 2000, d31_60: 3000, d61_90: 0, over90: 4000 })
  })
  it('daysPastDue: no due date ages from the invoice date', () => {
    expect(daysPastDue({ due_date: null, txn_date: '2026-12-07' }, today)).toBe(10)
    expect(daysPastDue({ due_date: '2026-12-31', txn_date: '2026-12-01' }, today)).toBeLessThan(0)
  })
})
