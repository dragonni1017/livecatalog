import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// QuickBooks invoice history (migration 0105): the qbXML request/response,
// the pull's database side, "gone quiet", and a whole Web Connector session
// driving the real /api/qbwc route against an in-memory database.

type Row = Record<string, unknown>
// noLineCols: migration 0105 applied but not 0111 (no with_lines / lines_error columns).
const st = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, failUpsert: false, failLines: false, missing: false, noLineCols: false }))

vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => {} }))
vi.mock('../lib/supabase', () => {
  function q(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    let op = 'select'
    let payload: unknown
    let head = false
    let single = false
    let cols = ''
    const rows = () => (st.tables[table] ??= [])
    const run = () => {
      // Before migration 0105 PostgREST doesn't know these tables.
      if (st.missing && table.startsWith('qb_invoice')) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` } }
      // Before 0111: no lines table, no line columns on the pull state.
      if (st.noLineCols && table === 'qb_invoice_lines') return { data: null, error: { code: 'PGRST205', message: 'no table' } }
      if (st.noLineCols && table === 'qb_invoice_pull_state') {
        if (op === 'select' && cols.includes('with_lines')) return { data: null, error: { code: '42703', message: 'column does not exist' } }
        if (op === 'update' && payload && typeof payload === 'object' && 'with_lines' in payload) return { data: null, error: { code: 'PGRST204', message: "Could not find the 'with_lines' column" } }
      }
      if (op === 'upsert') {
        if (st.failUpsert && table === 'qb_invoices') return { data: null, error: { message: 'disk full' } }
        if (st.failLines && table === 'qb_invoice_lines') return { data: null, error: { message: 'lines full' } }
        const same = table === 'qb_invoices' ? (x: Row, r: Row) => x.txn_id === r.txn_id
          : table === 'qb_invoice_lines' ? (x: Row, r: Row) => x.txn_id === r.txn_id && x.line_no === r.line_no
          : (x: Row, r: Row) => x.id === r.id
        for (const r of payload as Row[]) {
          const i = rows().findIndex((x) => same(x, r))
          if (i >= 0) rows()[i] = { ...rows()[i], ...r }
          else rows().push({ ...r })
        }
        return { data: null, error: null }
      }
      if (op === 'insert') { rows().push(...(Array.isArray(payload) ? payload : [payload]) as Row[]); return { data: null, error: null } }
      const hit = rows().filter((r) => filters.every((f) => f(r)))
      if (op === 'update') { hit.forEach((r) => Object.assign(r, payload)); return { data: hit.map((r) => ({ ...r })), error: null } }
      if (op === 'delete') { st.tables[table] = rows().filter((r) => !hit.includes(r)); return { data: null, error: null } }
      if (head) return { data: null, error: null, count: hit.length }
      return { data: single ? hit[0] ?? null : hit.map((r) => ({ ...r })), error: null, count: hit.length }
    }
    const b: Record<string, unknown> = {
      select: (c?: string, o?: { head?: boolean }) => { if (op === 'select') cols = c ?? ''; if (o?.head) head = true; return b },
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
      lt: (k: string, v: string) => { filters.push((r) => String(r[k]) < v); return b },
      in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return b },
      is: (k: string) => { filters.push((r) => r[k] == null); return b },
      or: (expr: string) => {
        const terms = expr.split(',').map((t) => { const [k, op, ...v] = t.split('.'); return { k, op, v: v.join('.') } })
        const val = (v: string) => (v === 'true' ? true : v === 'false' ? false : v === 'null' ? null : v)
        filters.push((r) => terms.some((t) => (t.op === 'is' ? r[t.k] == null : r[t.k] === val(t.v))))
        return b
      },
      not: (k: string, o: string, v: string) => { const list = v.replace(/[()"]/g, '').split(','); filters.push((r) => !(o === 'in' ? list.includes(String(r[k])) : r[k] === v)); return b },
      order: () => b, limit: () => b, range: () => b,
      update: (p: Row) => { op = 'update'; payload = p; return b },
      upsert: (p: Row[]) => { op = 'upsert'; payload = p; return b },
      insert: (p: Row | Row[]) => { op = 'insert'; payload = p; return b },
      delete: () => { op = 'delete'; return b },
      maybeSingle: async () => { single = true; return run() },
      single: async () => { single = true; return run() },
      then: (res: (v: unknown) => void) => res(run()),
    }
    return b
  }
  return { getAdminClient: () => ({ from: q }) }
})

const { buildInvoicePullRq, parseInvoicePullRs } = await import('../lib/qbxml')
const { requestInvoicePull, storeInvoicePage, autoRequestInvoicePull, windowStart, dropInvoicesNotSeen } = await import('../lib/qb-invoice-pull')
const { foldInvoices, matchesQuiet, daysSince } = await import('../lib/customer-activity')
const { POST } = await import('../app/api/qbwc/route')

const invoiceRs = (rets: string, attrs = '', status = 'statusCode="0" statusSeverity="Info" statusMessage="Status OK"') =>
  `<?xml version="1.0" ?><QBXML><QBXMLMsgsRs><InvoiceQueryRs requestID="1" ${status} ${attrs}>${rets}</InvoiceQueryRs></QBXMLMsgsRs></QBXML>`
const ret = (txn: string, list: string, date: string, sub: string, name = 'Shop One') =>
  `<InvoiceRet><TxnID>${txn}</TxnID><CustomerRef><ListID>${list}</ListID><FullName>${name}</FullName></CustomerRef><TxnDate>${date}</TxnDate><Subtotal>${sub}</Subtotal></InvoiceRet>`

beforeEach(() => {
  st.failUpsert = false
  st.failLines = false
  st.missing = false
  st.noLineCols = false
  process.env.QB_ITEM_PULL_DAILY = 'off'
  delete process.env.QB_INVOICE_PULL_WEEKLY
  st.tables = {
    qb_invoice_pull_state: [{ id: 1, status: 'idle', iterator_id: null, pulled_count: 0, from_date: null, requested_at: null, completed_at: null }],
    qb_customer_pull_state: [{ id: 1, status: 'done', iterator_id: null, pulled_count: 0, requested_at: null }],
    qb_item_pull_state: [{ id: 1, status: 'done', iterator_id: null, pulled_count: 0, requested_at: null }],
    qb_sessions: [{ ticket: 'T1', opened_at: new Date().toISOString(), closed_at: null, pending_request_kind: null, pending_order_id: null, pending_ref: null }],
    qb_invoices: [],
    qb_invoice_lines: [],
    qb_sync_queue: [],
    audit_log: [],
  }
})

describe('qbXML', () => {
  it('asks for four fields since a date, in qbXML element order, and repeats the filter on Continue', () => {
    const start = buildInvoicePullRq({ iterator: 'Start', maxReturned: 100, fromDate: '2025-12-08' })
    expect(start).toContain('<InvoiceQueryRq requestID="1" iterator="Start"><MaxReturned>100</MaxReturned><TxnDateRangeFilter><FromTxnDate>2025-12-08</FromTxnDate></TxnDateRangeFilter><IncludeRetElement>TxnID</IncludeRetElement><IncludeRetElement>CustomerRef</IncludeRetElement><IncludeRetElement>TxnDate</IncludeRetElement><IncludeRetElement>Subtotal</IncludeRetElement></InvoiceQueryRq>')
    const cont = buildInvoicePullRq({ iterator: 'Continue', iteratorID: '{abc}', maxReturned: 100, fromDate: '2025-12-08' })
    expect(cont).toContain('iterator="Continue" iteratorID="{abc}"><MaxReturned>100</MaxReturned><TxnDateRangeFilter>')
  })

  it('parses headers, cents, the iterator; skips broken rows; "no match" is an empty success', () => {
    const r = parseInvoicePullRs(invoiceRs(ret('T-1', 'L1', '2026-11-02', '1234.565') + ret('T-2', 'L2', '2026-10-01', '') + '<InvoiceRet><TxnID>T-3</TxnID></InvoiceRet>', 'iteratorRemainingCount="40" iteratorID="{it}"'))
    expect(r.status.ok).toBe(true)
    expect(r.invoices).toEqual([
      { txnId: 'T-1', customerListId: 'L1', customerName: 'Shop One', txnDate: '2026-11-02', subtotalCents: 123457 },
      { txnId: 'T-2', customerListId: 'L2', customerName: 'Shop One', txnDate: '2026-10-01', subtotalCents: undefined },
    ])
    expect([r.iteratorId, r.remainingCount]).toEqual(['{it}', 40])
    const none = parseInvoicePullRs(invoiceRs('', '', 'statusCode="1" statusSeverity="Info" statusMessage="A query request did not find a matching object in QuickBooks"'))
    expect([none.status.ok, none.invoices]).toEqual([true, []])
    const bad = parseInvoicePullRs(invoiceRs('', '', 'statusCode="1000" statusSeverity="Error" statusMessage="There has been an internal error"'))
    expect(bad.status.ok).toBe(false)
  })

  it('with lines: IncludeLineItems after the date filter, the two line aggregates after the four fields', () => {
    const rq = buildInvoicePullRq({ iterator: 'Start', maxReturned: 50, fromDate: '2025-12-08', withLines: true })
    expect(rq).toContain('</TxnDateRangeFilter><IncludeLineItems>true</IncludeLineItems><IncludeRetElement>TxnID</IncludeRetElement>')
    expect(rq).toContain('<IncludeRetElement>Subtotal</IncludeRetElement><IncludeRetElement>InvoiceLineRet</IncludeRetElement><IncludeRetElement>InvoiceLineGroupRet</IncludeRetElement></InvoiceQueryRq>')
  })

  it('parses item lines, including lines inside an item group; skips lines without an item', () => {
    const lines = `<InvoiceLineRet><ItemRef><ListID>I1</ListID><FullName>Cat:F1</FullName></ItemRef><Quantity>3</Quantity><Amount>4.505</Amount></InvoiceLineRet>`
      + `<InvoiceLineRet><Desc>Thank you</Desc></InvoiceLineRet>`
      + `<InvoiceLineGroupRet><ItemGroupRef><FullName>Kit</FullName></ItemGroupRef><InvoiceLineRet><ItemRef><FullName>K1</FullName></ItemRef><Quantity>1</Quantity></InvoiceLineRet><InvoiceLineRet><ItemRef><FullName>K2</FullName></ItemRef></InvoiceLineRet></InvoiceLineGroupRet>`
    const r = parseInvoicePullRs(invoiceRs(`<InvoiceRet><TxnID>T-1</TxnID><CustomerRef><ListID>L1</ListID></CustomerRef><TxnDate>2026-11-02</TxnDate>${lines}</InvoiceRet>`))
    expect(r.invoices[0].lines).toEqual([
      { lineNo: 1, itemListId: 'I1', itemFullName: 'Cat:F1', qty: 3, amountCents: 451 },
      { lineNo: 2, itemListId: undefined, itemFullName: 'K1', qty: 1, amountCents: undefined },
      { lineNo: 3, itemListId: undefined, itemFullName: 'K2', qty: undefined, amountCents: undefined },
    ])
    // A headers-only answer has no lines key at all.
    expect(parseInvoicePullRs(invoiceRs(ret('T-2', 'L1', '2026-11-02', '1.00'))).invoices[0]).not.toHaveProperty('lines')
  })
})

describe('pull state and storage', () => {
  it('a request sets a 12-month window; a second is refused while one runs; weekly auto-request', async () => {
    const now = new Date('2026-12-08T12:00:00Z')
    const db = (await import('../lib/supabase')).getAdminClient()
    expect(await requestInvoicePull(db, { by: 'boss@example.com', now })).toEqual({ ok: true })
    expect(st.tables.qb_invoice_pull_state[0]).toMatchObject({ status: 'requested', from_date: '2025-12-08', iterator_id: null })
    expect(await requestInvoicePull(db, { by: 'boss@example.com', now })).toMatchObject({ ok: false, status: 409 })
    // Weekly: not again until 7 days after the last request/finish.
    Object.assign(st.tables.qb_invoice_pull_state[0], { status: 'done', requested_at: now.toISOString(), completed_at: now.toISOString() })
    expect(await autoRequestInvoicePull(db, new Date('2026-12-14T12:00:00Z'))).toBe(false)
    expect(await autoRequestInvoicePull(db, new Date('2026-12-15T13:00:00Z'))).toBe(true)
    process.env.QB_INVOICE_PULL_WEEKLY = 'off'
    st.tables.qb_invoice_pull_state[0].status = 'done'
    expect(await autoRequestInvoicePull(db, new Date('2027-01-30T00:00:00Z'))).toBe(false)
    expect(windowStart(now)).toBe('2025-12-08')
  })

  it('stores a page with every key on every row, de-duplicated by TxnID', async () => {
    const db = (await import('../lib/supabase')).getAdminClient()
    expect(await storeInvoicePage(db, [
      { txnId: 'A', customerListId: 'L1', txnDate: '2026-11-01', subtotalCents: 100 },
      { txnId: 'A', customerListId: 'L1', txnDate: '2026-11-01', subtotalCents: 150 },
      { txnId: 'B', customerListId: 'L2', customerName: 'Two', txnDate: '2026-10-01' },
    ], '2026-12-08T00:00:00Z')).toBeNull()
    expect(st.tables.qb_invoices.map((r) => Object.keys(r).sort().join(','))).toEqual(Array(2).fill('customer_list_id,customer_name,pulled_at,subtotal_cents,txn_date,txn_id'))
    expect(st.tables.qb_invoices.find((r) => r.txn_id === 'A')?.subtotal_cents).toBe(150)
  })
})

describe('gone quiet', () => {
  const now = new Date('2026-12-08T00:00:00Z')
  const act = foldInvoices([
    { customer_list_id: 'L1', txn_date: '2026-09-01', subtotal_cents: 5000 },
    { customer_list_id: 'L1', txn_date: '2026-06-01', subtotal_cents: 2500 },
    { customer_list_id: 'L2', txn_date: '2026-11-30', subtotal_cents: null },
  ])
  it('folds invoices per customer', () => {
    expect(act.get('L1')).toEqual({ last: '2026-09-01', count: 2, totalCents: 7500 })
    expect(act.get('L2')).toEqual({ last: '2026-11-30', count: 1, totalCents: 0 })
    expect(daysSince('2026-09-01', now)).toBe(98)
  })
  it('60/90 = bought this year but not for that long; none = nothing in 12 months', () => {
    expect(['', '60', '90', 'none'].map((f) => matchesQuiet(act.get('L1'), f as never, now))).toEqual([true, true, true, false])
    expect(['60', '90', 'none'].map((f) => matchesQuiet(act.get('L2'), f as never, now))).toEqual([false, false, false])
    expect(['60', '90', 'none'].map((f) => matchesQuiet(undefined, f as never, now))).toEqual([false, false, true])
  })
})

describe('a Web Connector session pulls invoice history', () => {
  const NS = 'http://developer.intuit.com/'
  const env = (body: string) => `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${body}</soap:Body></soap:Envelope>`
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const call = async (xml: string) => (await POST(new NextRequest('http://x/api/qbwc', { method: 'POST', body: xml, headers: { 'content-type': 'text/xml' } }))).text()
  const send = () => call(env(`<sendRequestXML xmlns="${NS}"><ticket>T1</ticket></sendRequestXML>`))
  const receive = (qbxml: string) => call(env(`<receiveResponseXML xmlns="${NS}"><ticket>T1</ticket><response>${esc(qbxml)}</response></receiveResponseXML>`))
  const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')

  it('open invoices (0123): daily by itself, unpaid only with details, pages through, then marks paid what QuickBooks no longer returns', async () => {
    // The weekly history pull ran just now, so this session goes to the open pull.
    st.tables.qb_invoice_pull_state[0] = { ...st.tables.qb_invoice_pull_state[0], status: 'done', requested_at: new Date().toISOString(), completed_at: new Date().toISOString() }
    st.tables.qb_open_invoice_pull_state = [{ id: 1, status: 'idle', iterator_id: null, pulled_count: 0, requested_at: null, completed_at: null, error_message: null }]
    // Was unpaid; QuickBooks won't return it any more (paid since).
    st.tables.qb_invoices = [{ txn_id: 'PAID', customer_list_id: 'L1', customer_name: 'Shop One', txn_date: '2024-03-01', subtotal_cents: 5000, ref_number: '0007', is_paid: false, balance_cents: 5000, pulled_at: '2000-01-01T00:00:00Z' }]
    const open = (txn: string, refNo: string, bal: string) => `<InvoiceRet><TxnID>${txn}</TxnID><CustomerRef><ListID>L1</ListID><FullName>Shop One</FullName></CustomerRef><TxnDate>2024-02-01</TxnDate><Subtotal>${bal}</Subtotal><RefNumber>${refNo}</RefNumber><DueDate>2024-03-02</DueDate><BalanceRemaining>${bal}</BalanceRemaining><IsPaid>false</IsPaid></InvoiceRet>`
    const first = unesc(await send())
    expect(first).toContain('<PaidStatus>NotPaidOnly</PaidStatus>')
    expect(first).toContain('<IncludeRetElement>BalanceRemaining</IncludeRetElement>')
    expect(first).not.toContain('TxnDateRangeFilter')
    expect(first).not.toContain('IncludeLineItems')
    expect(st.tables.qb_sessions[0].pending_request_kind).toBe('open_invoice_query')
    await receive(invoiceRs(open('O-1', '001234', '400.50'), 'iteratorRemainingCount="1" iteratorID="{op}"'))
    expect(st.tables.qb_open_invoice_pull_state[0]).toMatchObject({ status: 'in_progress', iterator_id: '{op}' })
    expect(unesc(await send())).toContain('iterator="Continue" iteratorID="{op}"')
    await receive(invoiceRs(open('O-2', '001235', '99.00'), 'iteratorRemainingCount="0" iteratorID="{op}"'))
    expect(st.tables.qb_open_invoice_pull_state[0]).toMatchObject({ status: 'done', pulled_count: 2 })
    const by = Object.fromEntries(st.tables.qb_invoices.map((r) => [r.txn_id, r]))
    expect(by['O-1']).toMatchObject({ ref_number: '001234', balance_cents: 40050, is_paid: false, due_date: '2024-03-02' })
    expect(by.PAID).toMatchObject({ is_paid: true, balance_cents: 0 })
    expect(st.tables.audit_log).toContainEqual(expect.objectContaining({ action: 'qb_open_invoices_marked_paid' }))
  })

  it('the weekly cleanup keeps unpaid invoices (the open pull looks after them); paid and pre-details ones go', async () => {
    st.tables.qb_invoices = [
      { txn_id: 'UNPAID-OLD', is_paid: false, pulled_at: '2000-01-01T00:00:00Z' },
      { txn_id: 'PAID-OLD', is_paid: true, pulled_at: '2000-01-01T00:00:00Z' },
      { txn_id: 'NODETAIL-OLD', is_paid: null, pulled_at: '2000-01-01T00:00:00Z' },
      { txn_id: 'FRESH', is_paid: true, pulled_at: '2030-01-01T00:00:00Z' },
    ]
    await dropInvoicesNotSeen((await import('../lib/supabase')).getAdminClient() as never, '2026-12-17T00:00:00Z')
    expect(st.tables.qb_invoices.map((r) => r.txn_id).sort()).toEqual(['FRESH', 'UNPAID-OLD'])
  })

  it('requests itself (first time), pages through, keeps the session open, then drops invoices it no longer sees', async () => {
    st.tables.qb_invoices = [{ txn_id: 'OLD', customer_list_id: 'L9', customer_name: null, txn_date: '2025-01-01', subtotal_cents: 1, pulled_at: '2000-01-01T00:00:00Z' }]
    const first = unesc(await send())
    expect(first).toContain('<InvoiceQueryRq requestID="1" iterator="Start">')
    expect(st.tables.qb_sessions[0].pending_request_kind).toBe('invoice_query')
    expect(st.tables.qb_invoice_pull_state[0].status).toBe('in_progress')
    expect(st.tables.audit_log).toEqual([expect.objectContaining({ action: 'qb_invoice_pull_requested', performed_by: 'qbwc weekly invoice pull' })])

    const r1 = await receive(invoiceRs(ret('T-1', 'L1', '2026-11-02', '10.00'), 'iteratorRemainingCount="1" iteratorID="{it}"'))
    expect(r1).toContain('<receiveResponseXMLResult>50</receiveResponseXMLResult>') // not done: keep the session
    expect(st.tables.qb_invoice_pull_state[0]).toMatchObject({ status: 'in_progress', iterator_id: '{it}', pulled_count: 1 })
    expect(unesc(await send())).toContain('iterator="Continue" iteratorID="{it}"')

    const r2 = await receive(invoiceRs(ret('T-2', 'L2', '2026-10-01', '5.50'), 'iteratorRemainingCount="0" iteratorID="{it}"'))
    expect(r2).toContain('<receiveResponseXMLResult>100</receiveResponseXMLResult>')
    expect(st.tables.qb_invoice_pull_state[0]).toMatchObject({ status: 'done', iterator_id: null, pulled_count: 2 })
    expect(st.tables.qb_invoices.map((r) => r.txn_id).sort()).toEqual(['T-1', 'T-2']) // OLD dropped
    expect(st.tables.qb_sessions[0].pending_request_kind).toBeNull()
  })

  it('a QuickBooks error or a failed write stops the pull as an error, never as done', async () => {
    const qbError = invoiceRs('', '', 'statusCode="1000" statusSeverity="Error" statusMessage="There has been an internal error when processing the request."')
    // Asking for details (0122) and lines (0111), refused: first start over
    // without the details (lines kept), not an error.
    const first = unesc(await send())
    expect(first).toContain('<IncludeRetElement>BalanceRemaining</IncludeRetElement>')
    expect(first).toContain('<IncludeLineItems>true</IncludeLineItems>')
    await receive(qbError)
    expect(st.tables.qb_invoice_pull_state[0]).toMatchObject({ status: 'requested', with_details: false, with_lines: true, iterator_id: null, details_error: 'QuickBooks: There has been an internal error when processing the request.' })
    expect(st.tables.audit_log).toContainEqual(expect.objectContaining({ action: 'qb_invoice_pull_details_dropped' }))
    // Refused again with lines: start over without lines.
    const second = unesc(await send())
    expect(second).not.toContain('BalanceRemaining')
    expect(second).toContain('<IncludeLineItems>true</IncludeLineItems>')
    await receive(qbError)
    expect(st.tables.qb_invoice_pull_state[0]).toMatchObject({ status: 'requested', with_lines: false, iterator_id: null, lines_error: 'QuickBooks: There has been an internal error when processing the request.' })
    expect(st.tables.audit_log).toContainEqual(expect.objectContaining({ action: 'qb_invoice_pull_lines_dropped' }))
    // Headers only now; the same refusal is a real error.
    const again = unesc(await send())
    expect(again).toContain('<InvoiceQueryRq')
    expect(again).not.toContain('IncludeLineItems')
    await receive(qbError)
    expect(st.tables.qb_invoice_pull_state[0]).toMatchObject({ status: 'error', error_message: 'There has been an internal error when processing the request.' })

    st.tables.qb_invoice_pull_state[0].status = 'requested'
    st.failUpsert = true
    await send()
    await receive(invoiceRs(ret('T-1', 'L1', '2026-11-02', '10.00'), 'iteratorRemainingCount="0" iteratorID="{it}"'))
    expect(st.tables.qb_invoice_pull_state[0]).toMatchObject({ status: 'error', error_message: 'Stored 0 of 1 invoices: disk full' })
  })

  it('with lines (0111): stores each line with its SKU, then drops lines it no longer sees', async () => {
    st.tables.qb_invoice_lines = [{ txn_id: 'GONE', line_no: 1, customer_list_id: 'L1', txn_date: '2025-02-01', sku: 'X', qty: 1, amount_cents: 1, pulled_at: '2000-01-01T00:00:00Z' }]
    const first = unesc(await send())
    expect(first).toContain('<MaxReturned>50</MaxReturned>')
    expect(first).toContain('<IncludeLineItems>true</IncludeLineItems>')
    const withLines = `<InvoiceRet><TxnID>T-1</TxnID><CustomerRef><ListID>L1</ListID><FullName>Shop One</FullName></CustomerRef><TxnDate>2026-11-02</TxnDate><Subtotal>30.00</Subtotal>`
      + `<InvoiceLineRet><TxnLineID>a</TxnLineID><ItemRef><ListID>I1</ListID><FullName>Bows:F100</FullName></ItemRef><Quantity>2</Quantity><Amount>20.00</Amount></InvoiceLineRet>`
      + `<InvoiceLineRet><TxnLineID>b</TxnLineID><ItemRef><ListID>I2</ListID><FullName>R200</FullName></ItemRef><Quantity>1</Quantity><Amount>10.00</Amount></InvoiceLineRet></InvoiceRet>`
    await receive(invoiceRs(withLines, 'iteratorRemainingCount="0" iteratorID="{it}"'))
    expect(st.tables.qb_invoice_pull_state[0]).toMatchObject({ status: 'done', with_lines: true })
    expect(st.tables.qb_invoice_lines).toEqual([
      { txn_id: 'T-1', line_no: 1, customer_list_id: 'L1', txn_date: '2026-11-02', item_list_id: 'I1', item_full_name: 'Bows:F100', sku: 'F100', qty: 2, amount_cents: 2000, pulled_at: expect.any(String) },
      { txn_id: 'T-1', line_no: 2, customer_list_id: 'L1', txn_date: '2026-11-02', item_list_id: 'I2', item_full_name: 'R200', sku: 'R200', qty: 1, amount_cents: 1000, pulled_at: expect.any(String) },
    ])
  })

  it('a headers-only finish leaves the stored lines alone', async () => {
    st.tables.qb_invoice_lines = [{ txn_id: 'KEEP', line_no: 1, customer_list_id: 'L1', txn_date: '2026-01-01', sku: 'X', qty: 1, amount_cents: 1, pulled_at: '2000-01-01T00:00:00Z' }]
    Object.assign(st.tables.qb_invoice_pull_state[0], { status: 'requested', with_lines: false, requested_at: new Date().toISOString() })
    expect(unesc(await send())).not.toContain('IncludeLineItems')
    await receive(invoiceRs(ret('T-1', 'L1', '2026-11-02', '10.00'), 'iteratorRemainingCount="0" iteratorID="{it}"'))
    expect(st.tables.qb_invoice_pull_state[0].status).toBe('done')
    expect(st.tables.qb_invoice_lines.map((r) => r.txn_id)).toEqual(['KEEP'])
  })

  it('a failed line write restarts the pull without lines; the invoice headers were kept', async () => {
    st.failLines = true
    await send()
    const one = `<InvoiceRet><TxnID>T-1</TxnID><CustomerRef><ListID>L1</ListID></CustomerRef><TxnDate>2026-11-02</TxnDate><Subtotal>2.00</Subtotal><InvoiceLineRet><ItemRef><FullName>F1</FullName></ItemRef><Quantity>1</Quantity></InvoiceLineRet></InvoiceRet>`
    await receive(invoiceRs(one, 'iteratorRemainingCount="3" iteratorID="{it}"'))
    expect(st.tables.qb_invoice_pull_state[0]).toMatchObject({ status: 'requested', with_lines: false, iterator_id: null, lines_error: 'Stored invoice lines failed: lines full' })
    expect(st.tables.qb_invoices.map((r) => r.txn_id)).toEqual(['T-1'])
  })

  it('before migration 0111 the pull runs headers-only, as before', async () => {
    st.noLineCols = true
    const first = unesc(await send())
    expect(first).toContain('<InvoiceQueryRq requestID="1" iterator="Start"><MaxReturned>100</MaxReturned>')
    expect(first).not.toContain('IncludeLineItems')
    await receive(invoiceRs(ret('T-1', 'L1', '2026-11-02', '10.00'), 'iteratorRemainingCount="0" iteratorID="{it}"'))
    expect(st.tables.qb_invoice_pull_state[0].status).toBe('done')
    expect(st.tables.qb_invoices.map((r) => r.txn_id)).toEqual(['T-1'])
  })

  it('before migration 0105 nothing changes: no invoice request is sent, and the admin request says to run it', async () => {
    st.missing = true
    expect(unesc(await send())).not.toContain('InvoiceQueryRq')
    expect(st.tables.qb_sessions[0].pending_request_kind).toBeNull()
    expect(await requestInvoicePull((await import('../lib/supabase')).getAdminClient(), { by: 'boss@example.com' })).toMatchObject({ ok: false, status: 503 })
  })
})
