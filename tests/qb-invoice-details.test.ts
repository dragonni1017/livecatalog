import { describe, expect, it } from 'vitest'
import { buildInvoicePullRq, parseInvoicePullRs } from '../lib/qbxml'
import { storeInvoicePage } from '../lib/qb-invoice-pull'

const rs = (rets: string) => `<?xml version="1.0"?><QBXML><QBXMLMsgsRs><InvoiceQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">${rets}</InvoiceQueryRs></QBXMLMsgsRs></QBXML>`
const ret = (extra: string) => `<InvoiceRet><TxnID>T-1</TxnID><TxnDate>2026-11-02</TxnDate><CustomerRef><ListID>L1</ListID><FullName>Shop A</FullName></CustomerRef><Subtotal>1250.00</Subtotal>${extra}</InvoiceRet>`

describe('buildInvoicePullRq: details (0122)', () => {
  it('asks for the six detail fields only with withDetails', () => {
    const on = buildInvoicePullRq({ iterator: 'Start', maxReturned: 50, fromDate: '2025-12-17', withDetails: true })
    for (const f of ['RefNumber', 'DueDate', 'BalanceRemaining', 'IsPaid', 'TermsRef', 'PONumber']) expect(on).toContain(`<IncludeRetElement>${f}</IncludeRetElement>`)
    const off = buildInvoicePullRq({ iterator: 'Start', maxReturned: 50, fromDate: '2025-12-17' })
    expect(off).not.toContain('BalanceRemaining')
    expect(off).toContain('<IncludeRetElement>Subtotal</IncludeRetElement>')
  })
})

describe('parseInvoicePullRs: details', () => {
  it('reads number (leading zeros kept), due date, still owed, paid, terms, PO', () => {
    const r = parseInvoicePullRs(rs(ret('<RefNumber>001234</RefNumber><DueDate>2026-12-02</DueDate><BalanceRemaining>400.50</BalanceRemaining><IsPaid>false</IsPaid><TermsRef><FullName>Net 30</FullName></TermsRef><PONumber>PO-77</PONumber>')), { withDetails: true })
    expect(r.invoices[0]).toMatchObject({ txnId: 'T-1', subtotalCents: 125000, details: { refNumber: '001234', dueDate: '2026-12-02', balanceCents: 40050, isPaid: false, terms: 'Net 30', poNumber: 'PO-77' } })
  })
  it('paid in full; missing fields come back null', () => {
    const r = parseInvoicePullRs(rs(ret('<RefNumber>98</RefNumber><BalanceRemaining>0.00</BalanceRemaining><IsPaid>true</IsPaid>')), { withDetails: true })
    expect(r.invoices[0].details).toEqual({ refNumber: '98', dueDate: null, balanceCents: 0, isPaid: true, terms: null, poNumber: null })
  })
  it('without withDetails: no details key (headers as before)', () => {
    expect(parseInvoicePullRs(rs(ret('<RefNumber>98</RefNumber>'))).invoices[0]).not.toHaveProperty('details')
  })
})

describe('storeInvoicePage: details', () => {
  const capture = () => {
    const rows: Record<string, unknown>[] = []
    return { rows, db: { from: () => ({ upsert: async (r: Record<string, unknown>[]) => { rows.push(...r); return { error: null } } }) } as never }
  }
  const inv = { txnId: 'T-1', customerListId: 'L1', customerName: 'Shop A', txnDate: '2026-11-02', subtotalCents: 125000, details: { refNumber: '001234', dueDate: '2026-12-02', balanceCents: 40050, isPaid: false, terms: 'Net 30', poNumber: 'PO-77' } }
  it('with details: the six columns on every row', async () => {
    const c = capture()
    await storeInvoicePage(c.db, [inv, { ...inv, txnId: 'T-2', details: undefined }], 'now', true)
    expect(c.rows[0]).toMatchObject({ ref_number: '001234', due_date: '2026-12-02', balance_cents: 40050, is_paid: false, terms: 'Net 30', po_number: 'PO-77' })
    expect(Object.keys(c.rows[0]).sort()).toEqual(Object.keys(c.rows[1]).sort())
  })
  it('without details: the detail columns are left out entirely (stored values not blanked)', async () => {
    const c = capture()
    await storeInvoicePage(c.db, [inv], 'now', false)
    expect(c.rows[0]).not.toHaveProperty('balance_cents')
    expect(c.rows[0]).not.toHaveProperty('ref_number')
  })
})
