import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// QuickBooks' sales rep list (migration 0108): request/response, storage,
// name matching for suggestions, a whole Web Connector session, and the
// missing-info rule behind My customers' flags.

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, missing: false }))
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => {} }))
vi.mock('../lib/supabase', () => {
  const KEY: Record<string, string> = { qb_sales_reps: 'initial' }
  function q(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    let op = 'select'
    let payload: unknown
    let head = false
    let single = false
    const rows = () => (st.tables[table] ??= [])
    const run = () => {
      if (st.missing && table.startsWith('qb_sales_rep')) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` } }
      if (op === 'upsert') {
        const key = KEY[table] ?? 'id'
        for (const r of payload as Row[]) { const i = rows().findIndex((x) => x[key] === r[key]); if (i >= 0) rows()[i] = { ...rows()[i], ...r }; else rows().push({ ...r }) }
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

const { buildSalesRepQueryRq, parseSalesRepQueryRs } = await import('../lib/qbxml')
const { storeSalesReps, requestSalesRepPull, autoRequestSalesRepPull, loadQbRepNames } = await import('../lib/qb-sales-reps')
const { nameFitsLogin, samePerson, suggestReps } = await import('../lib/rep-code-suggestions')
const { missingInfo } = await import('../lib/customer-reps')
const { POST } = await import('../app/api/qbwc/route')
const { getAdminClient } = await import('../lib/supabase')

const rs = (rets: string, status = 'statusCode="0" statusSeverity="Info" statusMessage="Status OK"') =>
  `<?xml version="1.0" ?><QBXML><QBXMLMsgsRs><SalesRepQueryRs requestID="1" ${status}>${rets}</SalesRepQueryRs></QBXMLMsgsRs></QBXML>`
const ret = (initial: string, name: string, active = true) =>
  `<SalesRepRet><ListID>L-${initial}</ListID><Initial>${initial}</Initial><IsActive>${active}</IsActive><SalesRepEntityRef><ListID>E-${initial}</ListID><FullName>${name}</FullName></SalesRepEntityRef></SalesRepRet>`

beforeEach(() => {
  st.missing = false
  process.env.QB_ITEM_PULL_DAILY = 'off'
  process.env.QB_INVOICE_PULL_WEEKLY = 'off'
  st.tables = {
    qb_sales_rep_pull_state: [{ id: 1, status: 'idle', requested_at: null, completed_at: null }],
    qb_sales_reps: [],
    qb_customer_pull_state: [{ id: 1, status: 'done', iterator_id: null, pulled_count: 0, requested_at: null }],
    qb_invoice_pull_state: [{ id: 1, status: 'done', iterator_id: null, pulled_count: 0, from_date: null, requested_at: new Date().toISOString(), completed_at: new Date().toISOString() }],
    qb_item_pull_state: [{ id: 1, status: 'done', iterator_id: null, pulled_count: 0, requested_at: null }],
    qb_sessions: [{ ticket: 'T1', opened_at: new Date().toISOString(), closed_at: null, pending_request_kind: null, pending_order_id: null, pending_ref: null }],
    qb_sync_queue: [],
    audit_log: [],
  }
})

describe('qbXML', () => {
  it('asks for every rep, four fields, in qbXML element order', () => {
    expect(buildSalesRepQueryRq()).toContain('<SalesRepQueryRq requestID="1"><ActiveStatus>All</ActiveStatus><IncludeRetElement>ListID</IncludeRetElement><IncludeRetElement>Initial</IncludeRetElement><IncludeRetElement>IsActive</IncludeRetElement><IncludeRetElement>SalesRepEntityRef</IncludeRetElement></SalesRepQueryRq>')
  })
  it('parses code, name and active; "none" is an empty success; errors are errors', () => {
    expect(parseSalesRepQueryRs(rs(ret('LA', 'Laura Alvarez') + ret('SRG', 'Sam R. Gold', false) + '<SalesRepRet><ListID>x</ListID></SalesRepRet>')).reps).toEqual([
      { listId: 'L-LA', initial: 'LA', isActive: true, name: 'Laura Alvarez' },
      { listId: 'L-SRG', initial: 'SRG', isActive: false, name: 'Sam R. Gold' },
    ])
    expect(parseSalesRepQueryRs(rs('', 'statusCode="1" statusSeverity="Info" statusMessage="none"'))).toMatchObject({ status: { ok: true }, reps: [] })
    expect(parseSalesRepQueryRs(rs('', 'statusCode="1000" statusSeverity="Error" statusMessage="internal"')).status.ok).toBe(false)
  })
})

describe('storage and the weekly pull', () => {
  it('replaces the list: upper-cased codes, every key on every row, gone codes removed', async () => {
    const db = getAdminClient()
    st.tables.qb_sales_reps = [{ initial: 'OLD', name: 'Gone', is_active: true, qb_list_id: 'x', pulled_at: '2026-01-01T00:00:00Z' }]
    expect(await storeSalesReps(db, [{ initial: 'la', name: 'Laura Alvarez', isActive: true, listId: 'L1' }, { initial: 'KY' }], '2026-12-08T00:00:00Z')).toBeNull()
    expect(st.tables.qb_sales_reps.map((r) => [r.initial, r.name, r.is_active])).toEqual([['LA', 'Laura Alvarez', true], ['KY', null, null]])
    expect(st.tables.qb_sales_reps.every((r) => Object.keys(r).sort().join() === 'initial,is_active,name,pulled_at,qb_list_id')).toBe(true)
    expect((await loadQbRepNames(db)).byCode.get('LA')).toEqual({ name: 'Laura Alvarez', isActive: true })
  })
  it('requests itself the first time, then weekly; refuses while running; 503 before 0108', async () => {
    const db = getAdminClient()
    expect(await autoRequestSalesRepPull(db, new Date('2026-12-08T00:00:00Z'))).toBe(true)
    expect(await requestSalesRepPull(db, { by: 'x' })).toMatchObject({ ok: false, status: 409 })
    Object.assign(st.tables.qb_sales_rep_pull_state[0], { status: 'done', requested_at: '2026-12-08T00:00:00Z', completed_at: '2026-12-08T00:00:00Z' })
    expect(await autoRequestSalesRepPull(db, new Date('2026-12-14T00:00:00Z'))).toBe(false)
    expect(await autoRequestSalesRepPull(db, new Date('2026-12-15T01:00:00Z'))).toBe(true)
    st.missing = true
    expect(await requestSalesRepPull(db, { by: 'x' })).toMatchObject({ ok: false, status: 503 })
    expect(await autoRequestSalesRepPull(db)).toBe(false)
  })
})

describe('name matching for suggestions', () => {
  const REPS = ['jamesgreer@example.com', 'jolene@example.com', 'jacqui@example.com', 'rosa@example.com', 'kendra@example.com', 'clara@example.com', 'colinlee@example.com']
  it('fits a person to a login', () => {
    expect(nameFitsLogin('James Greer', 'jamesgreer')).toBe(true)
    expect(nameFitsLogin('James Greer', 'jgreer')).toBe(true)
    expect(nameFitsLogin('Rosa Lee', 'rosa')).toBe(true)
    expect(nameFitsLogin('Colin Lee', 'colinlee')).toBe(true)
    expect(nameFitsLogin('Laura Alvarez', 'kendra')).toBe(false)
    expect(nameFitsLogin('Jackie Chan', 'jackiechanson')).toBe(false)
  })
  it("QuickBooks' name decides: the one login it fits, or nothing", () => {
    const qbNames = new Map<string, string | null>([['CL', 'Colin Lee'], ['KY', 'Kendra Young'], ['LA', 'Laura Alvarez'], ['JACKY', 'Jacky Wong']])
    const r = suggestReps({ codes: ['CL', 'KY', 'LA', 'JACKY', 'R'], mapped: new Map(), reps: REPS, evidence: new Map(), qbNames })
    expect(Object.fromEntries([...r].map(([k, v]) => [k, `${v.repEmail.split('@')[0]}: ${v.why}`]))).toEqual({
      CL: 'colinlee: QuickBooks says this is Colin Lee', // initials alone fit clara AND colinlee
      KY: 'kendra: QuickBooks says this is Kendra Young', // initials alone fit nobody
      R: 'rosa: initials fit the login name', // no QuickBooks name: the old rules
      // LA: a name with no login -> no suggestion; JACKY: "Jacky" isn't a login either
    })
  })
})

describe('name matching, real-world shapes (invented names)', () => {
  it('a middle name, a reversed name, and a "show" account', () => {
    expect(nameFitsLogin('Ana Beth Cruz', 'anabeth')).toBe(true) // first + middle
    expect(nameFitsLogin('LIM ANA', 'analim')).toBe(true) // reversed
    expect(nameFitsLogin('ana show', 'ana')).toBe(true)
    expect(nameFitsLogin('Ana Beth Cruz', 'anacruzbeth')).toBe(false)
  })
  it('same person or not', () => {
    expect(samePerson('Ana', 'ANA CRUZ')).toBe(true)
    expect(samePerson('ana show', 'Ana Beth Cruz')).toBe(true)
    expect(samePerson('Ana Cruz', 'Ana M Lopez')).toBe(false)
    expect(samePerson('Ana Cruz', 'Bo Cruz')).toBe(false)
    expect(samePerson('Ana Lim', 'LIM ANA')).toBe(true) // reversed
  })
  it('a one-word name fits a login that starts with it', () => {
    expect(nameFitsLogin('anab show', 'anabeth')).toBe(true)
    expect(nameFitsLogin('Bo', 'bobby')).toBe(false) // too short to be sure
  })
  it('two different people fitting one login: both shown with a caution, so "Use all" skips them', () => {
    const qbNames = new Map<string, string | null>([['AC', 'Ana Cruz'], ['ALSHO', 'Ana Lopez'], ['BX', 'Bo Xu'], ['BXSHO', 'BO XU SHOW']])
    const r = suggestReps({ codes: ['AC', 'ALSHO', 'BX', 'BXSHO'], mapped: new Map(), reps: ['ana@x.com', 'bo@x.com'], evidence: new Map(), qbNames })
    expect(r.get('AC')).toMatchObject({ repEmail: 'ana@x.com', caution: 'QuickBooks also has Ana Lopez (ALSHO) for this login. Check which person ana is.' })
    expect(r.get('ALSHO')?.caution).toContain('Ana Cruz (AC)')
    // The same person on a show account is no reason for caution.
    expect(r.get('BX')).toEqual({ repEmail: 'bo@x.com', why: 'QuickBooks says this is Bo Xu' })
    expect(r.get('BXSHO')?.caution).toBeUndefined()
  })
})

describe('a Web Connector session pulls the rep list', () => {
  const NS = 'http://developer.intuit.com/'
  const env = (body: string) => `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${body}</soap:Body></soap:Envelope>`
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const call = async (xml: string) => (await POST(new NextRequest('http://x/api/qbwc', { method: 'POST', body: xml, headers: { 'content-type': 'text/xml' } }))).text()
  const send = () => call(env(`<sendRequestXML xmlns="${NS}"><ticket>T1</ticket></sendRequestXML>`))
  const receive = (qbxml: string) => call(env(`<receiveResponseXML xmlns="${NS}"><ticket>T1</ticket><response>${esc(qbxml)}</response></receiveResponseXML>`))
  const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')

  it('first poll asks for the list; the answer is stored and the pull is done', async () => {
    expect(unesc(await send())).toContain('<SalesRepQueryRq requestID="1">')
    expect(st.tables.qb_sessions[0].pending_request_kind).toBe('sales_rep_query')
    await receive(rs(ret('LA', 'Laura Alvarez') + ret('KY', 'Kendra Young')))
    expect(st.tables.qb_sales_reps.map((r) => r.initial)).toEqual(['LA', 'KY'])
    expect(st.tables.qb_sales_rep_pull_state[0]).toMatchObject({ status: 'done' })
    expect(st.tables.qb_sessions[0].pending_request_kind).toBeNull()
    // Next poll: nothing more to ask for that week.
    expect(unesc(await send())).not.toContain('SalesRepQueryRq')
  })
  it('a QuickBooks error is recorded, nothing stored', async () => {
    await send()
    await receive(rs('', 'statusCode="1000" statusSeverity="Error" statusMessage="There has been an internal error"'))
    expect(st.tables.qb_sales_rep_pull_state[0]).toMatchObject({ status: 'error', error_message: 'There has been an internal error' })
    expect(st.tables.qb_sales_reps).toEqual([])
  })
  it('before migration 0108 nothing is sent', async () => {
    st.missing = true
    expect(unesc(await send())).not.toContain('SalesRepQueryRq')
  })
})

describe('missing info (My customers flags)', () => {
  it('no usable email, no phone with an area code', () => {
    expect(missingInfo({ email: 'a@b.com', phone: '(559) 010-0100' })).toEqual([])
    expect(missingInfo({ email: 'not an email', phone: '555-0100' })).toEqual(['email', 'phone'])
    expect(missingInfo({ email: null, phone: null })).toEqual(['email', 'phone'])
    expect(missingInfo({ email: 'x; a@b.com', phone: '1-559-010-0100' })).toEqual([])
  })
})
