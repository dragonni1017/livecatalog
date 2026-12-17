import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import CustomerBalance from '../components/rep/CustomerBalance'
import { summarizeInvoices, type InvoiceRow } from '../lib/customer-invoices'

const row = (txn: string, o: Partial<InvoiceRow>): InvoiceRow => ({ txn_id: txn, ref_number: txn, txn_date: '2026-10-01', due_date: '2026-12-31', subtotal_cents: 10000, balance_cents: 10000, is_paid: false, terms: null, po_number: null, ...o })
const today = '2026-12-17'
const html = (rows: InvoiceRow[]) => renderToStaticMarkup(createElement(CustomerBalance, { summary: summarizeInvoices(rows, today), today, asOf: '2026-12-17T15:00:00Z' }))

describe('CustomerBalance (rep customer page)', () => {
  it('owes, overdue with count, each open invoice with days late and PO', () => {
    const h = html([row('1001', { due_date: '2026-12-07', balance_cents: 4000, po_number: 'PO-9' }), row('1002', { balance_cents: 6000 })])
    expect(h).toContain('$100.00')
    expect(h).toContain('$40.00 overdue')
    expect(h).toContain('(1 invoice)')
    expect(h).toContain('10 days late')
    expect(h).toContain('PO PO-9')
    expect(h).toContain('1002')
  })
  it('nothing owed', () => {
    expect(html([row('1', { is_paid: true, balance_cents: 0 })])).toContain('Nothing owed.')
  })
  it('more than 8 open: the oldest 8, then "and N more"', () => {
    const h = html(Array.from({ length: 11 }, (_, i) => row(`I${i}`, { due_date: `2026-12-${String(10 + i).padStart(2, '0')}` })))
    expect(h).toContain('and 3 more open invoices')
    expect(h).toContain('I0')
    expect(h).not.toContain('>I10<')
  })
})
