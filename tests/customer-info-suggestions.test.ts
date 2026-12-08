import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// Missing customer info suggested by reps (migration 0103): the rules, the rep
// route (only their own customers), the admin route (done / dismiss / "already
// in QuickBooks" / CSV) and the rep page box. Fake Supabase: tables are arrays
// that eq / in filters really apply to; inserts and updates change them.

type Row = Record<string, unknown>
const state = vi.hoisted(() => ({
  user: null as { id: string; email: string; app_metadata: { role?: string } } | null,
  tables: {} as Record<string, Row[]>,
  missing: false,
  allow: true,
  audits: [] as Record<string, unknown>[],
  n: 0,
}))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => state.user, getActorEmail: async () => 'boss@example.com' }))
vi.mock('../lib/audit', () => ({ logAudit: async (a: Record<string, unknown>) => { state.audits.push(a) } }))
vi.mock('../lib/rate-limit', () => ({ createRateLimiter: () => ({ hit: async () => state.allow }) }))
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND') }, useRouter: () => ({ refresh: () => {}, push: () => {} }) }))
vi.mock('../components/rep/StartOrderForCustomer', () => ({ default: () => 'START' }))

function query(table: string) {
  const filters: [string, string, unknown][] = []
  let op = 'select'
  let payload: unknown
  const match = (r: Row) => filters.every(([kind, k, v]) => (kind === 'eq' ? r[k] === v : kind === 'in' ? (v as unknown[]).includes(r[k]) : kind === 'is' ? r[k] == null : true))
  const result = () => {
    if (state.missing && table === 'customer_info_suggestions') return { data: null, error: { code: 'PGRST205', message: 'Could not find the table' } }
    const rows = (state.tables[table] ??= [])
    if (op === 'insert') {
      for (const r of (Array.isArray(payload) ? payload : [payload]) as Row[]) rows.push({ id: `00000000-0000-4000-8000-${String(++state.n).padStart(12, '0')}`, status: 'open', suggested_at: `2026-12-0${state.n}T00:00:00Z`, ...r })
      return { data: null, error: null }
    }
    const hit = rows.filter(match)
    if (op === 'update') { for (const r of hit) Object.assign(r, payload as Row); return { data: hit.map((r) => ({ id: r.id })), error: null } }
    return { data: hit, error: null }
  }
  const q: Record<string, unknown> = {}
  q.select = () => q
  q.order = () => q
  q.limit = () => q
  q.range = () => q
  q.eq = (k: string, v: unknown) => { filters.push(['eq', k, v]); return q }
  q.in = (k: string, v: unknown) => { filters.push(['in', k, v]); return q }
  q.is = (k: string, v: unknown) => { filters.push(['is', k, v]); return q }
  q.ilike = () => q
  q.insert = (p: unknown) => { op = 'insert'; payload = p; return q }
  q.update = (p: unknown) => { op = 'update'; payload = p; return q }
  q.maybeSingle = async () => { const r = result(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error } }
  q.then = (res: (v: unknown) => void, rej?: (e: unknown) => void) => { try { res(result()) } catch (e) { rej?.(e) } }
  return q
}
const fakeDb = { from: (t: string) => query(t) }
vi.mock('../lib/supabase', () => ({ getAdminClient: () => fakeDb }))

import { isInQuickBooks, sameSuggestion, suggestionsCsv, validateSuggestion } from '../lib/customer-info-suggestions'
import { POST as repPost } from '../app/rep/api/customer-info/route'
import { GET as adminGet, POST as adminPost } from '../app/admin/api/customer-info/route'
const { default: RepCustomerPage } = await import('../app/rep/customers/[listId]/page')

const ANN = 'ann@ly-usa.com', BOB = 'bob@ly-usa.com'
const req = (url: string, body?: unknown) => new NextRequest(`http://x${url}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) })
const sugs = () => state.tables.customer_info_suggestions ?? []

beforeEach(() => {
  state.user = { id: 'u-ann', email: ANN, app_metadata: { role: 'rep' } }
  state.missing = false
  state.allow = true
  state.audits = []
  state.n = 0
  state.tables = {
    qb_customer_directory: [
      { qb_customer_list_id: 'L1', full_name: 'Shop One', company_name: null, email: null, phone: '(555) 010-0001', sales_rep: 'AN' },
      { qb_customer_list_id: 'L2', full_name: 'Bob Shop', company_name: 'Bob Shop Inc', email: 'b@shop.com', phone: null, sales_rep: 'BK' },
    ],
    qb_rep_map: [{ initials: 'AN', rep_email: ANN }, { initials: 'BK', rep_email: BOB }],
    customer_rep_assignments: [],
    customers: [],
    customer_info_suggestions: [],
  }
})

describe('rules', () => {
  it('validates each field and keeps only the filled ones', () => {
    expect(validateSuggestion({ email: ' Pat@Shop.COM ', phone: '', company: '  Shop  One  LLC ', note: '' })).toEqual({
      ok: true, rows: [{ field: 'email', value: 'pat@shop.com' }, { field: 'company', value: 'Shop One LLC' }],
    })
    expect(validateSuggestion({ phone: '(555) 010-0002 x12' })).toMatchObject({ ok: true, rows: [{ field: 'phone' }] })
    expect(validateSuggestion({})).toEqual({ ok: false, error: 'Fill in at least one field.' })
    expect(validateSuggestion({ email: 'not-an-email' })).toMatchObject({ ok: false })
    expect(validateSuggestion({ phone: '555-0100' })).toMatchObject({ ok: false, error: 'Enter a phone number with area code.' })
    expect(validateSuggestion({ phone: 'call me 5550100000' })).toMatchObject({ ok: false })
    expect(validateSuggestion({ company: 'x' })).toMatchObject({ ok: false })
    expect(validateSuggestion({ note: 'n'.repeat(501) })).toMatchObject({ ok: false })
  })

  it('knows when QuickBooks has the value now', () => {
    const dir = { email: 'a@x.com; Pat@Shop.com', phone: '1-555-010-0002', company_name: 'Shop One, LLC' }
    expect(isInQuickBooks('email', 'pat@shop.com', dir)).toBe(true)
    expect(isInQuickBooks('phone', '(555) 010-0002', dir)).toBe(true)
    expect(isInQuickBooks('company', 'shop one llc', dir)).toBe(true)
    expect(isInQuickBooks('company', 'Shop Two', dir)).toBe(false)
    expect(isInQuickBooks('note', 'anything', dir)).toBe(false)
    expect(isInQuickBooks('email', 'pat@shop.com', null)).toBe(false)
  })

  it('treats the same phone / company written differently as a repeat', () => {
    expect(sameSuggestion({ field: 'phone', value: '555.010.0002' }, { field: 'phone', value: '(555) 010-0002' })).toBe(true)
    expect(sameSuggestion({ field: 'company', value: 'Shop & Co' }, { field: 'company', value: 'shop and co' })).toBe(true)
    expect(sameSuggestion({ field: 'email', value: 'a@x.com' }, { field: 'phone', value: 'a@x.com' })).toBe(false)
  })

  it('CSV quotes commas and defuses spreadsheet formulas', () => {
    const csv = suggestionsCsv([{
      id: 'i', qb_customer_list_id: 'L1', customer_name: 'Shop, One', field: 'note', value: '=HYPERLINK("x")', qb_value: null,
      suggested_by: ANN, suggested_at: '2026-12-08T00:00:00Z', status: 'open', resolved_by: null, resolved_at: null, qbNow: null, inQuickBooks: false,
    }])
    const line = csv.split('\r\n')[1]
    expect(line.startsWith('"Shop, One",Note,"\'=HYPERLINK(""x"")"')).toBe(true)
  })
})

describe('rep route', () => {
  it('stores what the rep filled in for their own customer, with what QuickBooks had', async () => {
    const res = await repPost(req('/rep/api/customer-info', { listId: 'L1', email: 'pat@shop.com', phone: '555-010-0009', company: '', note: 'Ask for Pat' }))
    expect(await res.json()).toEqual({ added: 3, repeats: 0 })
    expect(sugs().map((s) => [s.field, s.value, s.qb_value, s.suggested_by, s.customer_name])).toEqual([
      ['email', 'pat@shop.com', null, ANN, 'Shop One'],
      ['phone', '555-010-0009', '(555) 010-0001', ANN, 'Shop One'],
      ['note', 'Ask for Pat', null, ANN, 'Shop One'],
    ])
    expect(state.audits[0]).toMatchObject({ action: 'customer_info_suggested', entity_id: 'L1', new_value: 'email, phone, note' })
  })

  it('does not store the same open suggestion twice', async () => {
    await repPost(req('/rep/api/customer-info', { listId: 'L1', email: 'pat@shop.com' }))
    const res = await repPost(req('/rep/api/customer-info', { listId: 'L1', email: 'PAT@shop.com ' }))
    expect(await res.json()).toEqual({ added: 0, repeats: 1 })
    expect(sugs()).toHaveLength(1)
  })

  it("refuses another rep's customer, a non-rep, bad input and floods", async () => {
    expect((await repPost(req('/rep/api/customer-info', { listId: 'L2', email: 'x@y.com' }))).status).toBe(404)
    expect((await repPost(req('/rep/api/customer-info', { listId: 'NOPE', email: 'x@y.com' }))).status).toBe(404)
    expect((await repPost(req('/rep/api/customer-info', { listId: 'L1', email: 'bad' }))).status).toBe(400)
    state.allow = false
    expect((await repPost(req('/rep/api/customer-info', { listId: 'L1', email: 'x@y.com' }))).status).toBe(429)
    state.allow = true
    state.user = { id: 'u-c', email: 'buyer@x.com', app_metadata: {} }
    expect((await repPost(req('/rep/api/customer-info', { listId: 'L1', email: 'x@y.com' }))).status).toBe(403)
    expect(sugs()).toEqual([])
  })

  it('says so before migration 0103', async () => {
    state.missing = true
    expect((await repPost(req('/rep/api/customer-info', { listId: 'L1', email: 'x@y.com' }))).status).toBe(503)
  })
})

describe('admin route', () => {
  beforeEach(async () => {
    await repPost(req('/rep/api/customer-info', { listId: 'L1', email: 'pat@shop.com', company: 'Shop One LLC' }))
  })

  it('marks picked ones done, dismissed, and reopens them', async () => {
    const [a, b] = sugs()
    await adminPost(req('/admin/api/customer-info', { action: 'set', ids: [a.id], status: 'done' }))
    await adminPost(req('/admin/api/customer-info', { action: 'set', ids: [b.id], status: 'dismissed' }))
    expect(sugs().map((s) => [s.status, s.resolved_by])).toEqual([['done', 'boss@example.com'], ['dismissed', 'boss@example.com']])
    await adminPost(req('/admin/api/customer-info', { action: 'set', ids: [a.id], status: 'open' }))
    expect(sugs()[0]).toMatchObject({ status: 'open', resolved_by: null })
    expect((await adminPost(req('/admin/api/customer-info', { action: 'set', ids: ['nope'], status: 'done' }))).status).toBe(400)
    expect((await adminPost(req('/admin/api/customer-info', { action: 'set', ids: [a.id], status: 'gone' }))).status).toBe(400)
  })

  it('after a pull, closes the ones QuickBooks now has', async () => {
    Object.assign(state.tables.qb_customer_directory[0], { email: 'Pat@Shop.com' })
    const res = await adminPost(req('/admin/api/customer-info', { action: 'done_in_quickbooks' }))
    expect(await res.json()).toEqual({ ok: true, updated: 1 })
    expect(sugs().map((s) => [s.field, s.status])).toEqual([['email', 'done'], ['company', 'open']])
  })

  it('downloads a CSV of the open ones', async () => {
    const res = await adminGet(req('/admin/api/customer-info?status=open'))
    expect(res.headers.get('content-type')).toMatch(/text\/csv/)
    const csv = await res.text()
    expect(csv.split('\r\n')[0]).toMatch(/^QuickBooks customer,Field,Suggested value,QuickBooks has now/)
    expect(csv).toContain('Shop One,Email,pat@shop.com,,')
    expect(csv).toContain('Shop One,Company,Shop One LLC,,')
  })
})

describe('rep customer page', () => {
  const text = (el: unknown) => renderToStaticMarkup(el as ReactElement)

  it('shows the box with what QuickBooks is missing, and the rep’s own suggestions with status', async () => {
    await repPost(req('/rep/api/customer-info', { listId: 'L1', email: 'pat@shop.com' }))
    sugs()[0].status = 'done'
    const html = text(await RepCustomerPage({ params: Promise.resolve({ listId: 'L1' }) }))
    expect(html).toContain('Suggest missing info')
    expect(html).toContain('QuickBooks is missing 2 details for this customer.')
    expect(html).toContain('QuickBooks has: (555) 010-0001')
    expect(html).toContain('Added to QuickBooks')
    expect(html).toContain('pat@shop.com')
  })

  it('hides the box before migration 0103', async () => {
    state.missing = true
    const html = text(await RepCustomerPage({ params: Promise.resolve({ listId: 'L1' }) }))
    expect(html).not.toContain('Suggest missing info')
  })
})
