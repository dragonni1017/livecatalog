import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// QuickBooks invoice history (migration 0105): the qbXML request/response,
// the pull's database side, "gone quiet", and a whole Web Connector session
// driving the real /api/qbwc route against an in-memory database.

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, failUpsert: false, missing: false }))

vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => {} }))
vi.mock('../lib/supabase', () => {
  function q(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    let op = 'select'
    let payload: unknown
    let head = false
    let single = false
    const rows = () => (st.tables[table] ??= [])
    const run = () => {
      // Before migration 0105 PostgREST doesn't know these tables.
      if (st.missing && table.startsWith('qb_invoice')) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` } }
      if (op === 'upsert') {
        if (st.failUpsert && table === 'qb_invoices') return { data: null, error: { message: 'disk full' } }
        const key = table === 'qb_invoices' ? 'txn_id' : 'id'
        for (const r of payload as Row[]) {
          const i = rows().findIndex((x) => x[key] === r[key])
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
      select: (_c?: string, o?: { head?: boolean }) => { if (o?.head) head = true; return b },
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
      lt: (k: string, v: string) => { filters.push((r) => String(r[k]) < v); return b },
      in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return b },
      is: (k: string) => { filters.push((r) => r[k] == null); return b },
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
const { requestInvoicePull, storeInvoicePage, autoRequestInvoicePull, windowStart } = await import('../lib/qb-invoice-pull')
const { foldInvoices, matchesQuiet, daysSince } = await import('../lib/customer-activity')
const { POST } = await import('../app/api/qbwc/route')

const invoiceRs = (rets: string, attrs = '', status = 'statusCode="0" statusSeverity="Info" statusMessage="Status OK"') =>
  `<?xml version="1.0" ?><QBXML><QBXMLMsgsRs><InvoiceQueryRs requestID="1" ${status} ${attrs}>${rets}</InvoiceQueryRs></QBXMLMsgsRs></QBXML>`
const ret = (txn: string, list: string, date: string, sub: string, name = 'Shop One') =>
  `<InvoiceRet><TxnID>${txn}</TxnID><CustomerRef><ListID>${list}</ListID><FullName>${name}</FullName></CustomerRef><TxnDate>${date}</TxnDate><Subtotal>${sub}</Subtotal></InvoiceRet>`

beforeEach(() => {
  st.failUpsert = false
  st.missing = false
  process.env.QB_ITEM_PULL_DAILY = 'off'
  delete process.env.QB_INVOICE_PULL_WEEKLY
  st.tables = {
    qb_invoice_pull_state: [{ id: 1, status: 'idle', iterator_id: null, pulled_count: 0, from_date: null, requested_at: null, completed_at: null }],
    qb_customer_pull_state: [{ id: 1, status: 'done', iterator_id: null, pulled_count: 0, requested_at: null }],
    qb_item_pull_state: [{ id: 1, status: 'done', iterator_id: null, pulled_count: 0, requested_at: null }],
    qb_sessions: [{ ticket: 'T1', opened_at: new Date().toISOString(), closed_at: null, pending_request_kind: null, pending_order_id: null, pending_ref: null }],
    qb_invoices: [],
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
    await send()
    await receive(invoiceRs('', '', 'statusCode="1000" statusSeverity="Error" statusMessage="There has been an internal error when processing the request."'))
    expect(st.tables.qb_invoice_pull_state[0]).toMatchObject({ status: 'error', error_message: 'There has been an internal error when processing the request.' })

    st.tables.qb_invoice_pull_state[0].status = 'requested'
    st.failUpsert = true
    await send()
    await receive(invoiceRs(ret('T-1', 'L1', '2026-11-02', '10.00'), 'iteratorRemainingCount="0" iteratorID="{it}"'))
    expect(st.tables.qb_invoice_pull_state[0]).toMatchObject({ status: 'error', error_message: 'Stored 0 of 1 invoices: disk full' })
  })

  it('before migration 0105 nothing changes: no invoice request is sent, and the admin request says to run it', async () => {
    st.missing = true
    expect(unesc(await send())).not.toContain('InvoiceQueryRq')
    expect(st.tables.qb_sessions[0].pending_request_kind).toBeNull()
    expect(await requestInvoicePull((await import('../lib/supabase')).getAdminClient(), { by: 'boss@example.com' })).toMatchObject({ ok: false, status: 503 })
  })
})
