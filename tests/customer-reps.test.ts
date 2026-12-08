import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// Customers' sales reps (migration 0101): the QuickBooks Rep field parse and
// directory write, the effective-rep rules, the admin route, the rep pages and
// order auto-assignment. A small fake Supabase client: tables are arrays of
// rows that eq / in / ilike / is filters really apply to, every write is
// recorded, and `missing` simulates migration 0101 not being applied yet.

type Row = Record<string, unknown>
const state = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  tables: {} as Record<string, Row[]>,
  writes: [] as { table: string; op: string; payload?: unknown; filters: [string, string, unknown][] }[],
  missing: false,
  repUsers: [] as { id: string; email: string; app_metadata: { role: string }; banned_until?: string | null }[],
  audits: [] as Record<string, unknown>[],
}))

vi.mock('../lib/auth-server', () => ({
  getSessionUser: async () => state.user,
  getActorEmail: async () => 'boss@example.com',
}))
vi.mock('../lib/audit', () => ({ logAudit: async (a: Record<string, unknown>) => { state.audits.push(a) } }))
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND') } }))
// The client button needs the cart; here it just shows what it was handed.
vi.mock('../components/rep/StartOrderForCustomer', () => ({
  default: (p: { customerLabel: string; start: { contact: Record<string, string> }; tierCode: string | null }) =>
    `START[${p.customerLabel}|${p.start.contact.email}|${p.start.contact.placedByRep}|${p.tierCode ?? '-'}]`,
}))
vi.mock('../components/rep/SuggestCustomerInfo', () => ({ default: () => 'SUGGEST' }))
vi.mock('../components/LogCall', () => ({ default: (p: { listId: string }) => `LOGCALL[${p.listId}]` }))

const NEW_TABLES = ['qb_rep_map', 'customer_rep_assignments']
function likeToRegex(p: string): RegExp {
  let out = ''
  for (let i = 0; i < p.length; i++) {
    const ch = p[i]
    if (ch === '\\') { out += p[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue }
    out += ch === '%' ? '.*' : ch === '_' ? '.' : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`, 'i')
}

function query(table: string) {
  const filters: [string, string, unknown][] = []
  let op = 'select'
  let payload: unknown
  let cols = ''
  let range: [number, number] | null = null
  const missingErr = () => {
    if (!state.missing) return null
    if (NEW_TABLES.includes(table)) return { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` }
    if (table === 'qb_customer_directory') {
      const keys = op === 'upsert' ? (Array.isArray(payload) ? payload : [payload]).flatMap((r) => Object.keys(r as Row)) : cols.split(',').map((c) => c.trim())
      if (keys.includes('sales_rep')) return { code: op === 'upsert' ? 'PGRST204' : '42703', message: `Could not find the 'sales_rep' column of 'qb_customer_directory'` }
    }
    return null
  }
  const match = (r: Row) => filters.every(([kind, k, v]) => {
    if (kind === 'eq') return r[k] === v
    if (kind === 'in') return (v as unknown[]).includes(r[k])
    if (kind === 'is') return r[k] == null
    if (kind === 'ilike') return typeof r[k] === 'string' && likeToRegex(v as string).test(r[k] as string)
    return true
  })
  const result = () => {
    const error = missingErr()
    if (error) return { data: null, error }
    const rows = state.tables[table] ?? []
    if (op === 'select') {
      let out = rows.filter(match)
      if (range) out = out.slice(range[0], range[1] + 1)
      return { data: out, error: null }
    }
    state.writes.push({ table, op, payload, filters: [...filters] })
    if (op === 'update') return { data: rows.filter(match).map((r) => ({ id: r.id })), error: null }
    return { data: null, error: null }
  }
  const q: Record<string, unknown> = {}
  q.select = (c?: string) => { if (op === 'select') cols = c ?? ''; return q }
  q.order = () => q
  q.limit = () => q
  q.range = (a: number, b: number) => { range = [a, b]; return q }
  q.eq = (k: string, v: unknown) => { filters.push(['eq', k, v]); return q }
  q.in = (k: string, v: unknown) => { filters.push(['in', k, v]); return q }
  q.is = (k: string, v: unknown) => { filters.push(['is', k, v]); return q }
  q.neq = () => q
  q.ilike = (k: string, v: unknown) => { filters.push(['ilike', k, v]); return q }
  q.upsert = (p: unknown) => { op = 'upsert'; payload = p; return q }
  q.update = (p: unknown) => { op = 'update'; payload = p; return q }
  q.delete = () => { op = 'delete'; return q }
  q.maybeSingle = async () => { const r = result(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error } }
  q.then = (res: (v: unknown) => void, rej?: (e: unknown) => void) => { try { res(result()) } catch (e) { rej?.(e) } }
  return q
}
const fakeDb = {
  from: (t: string) => query(t),
  auth: { admin: { listUsers: async () => ({ data: { users: state.repUsers }, error: null }) } },
}
vi.mock('../lib/supabase', () => ({ getAdminClient: () => fakeDb }))

import { parseCustomerFullQueryRs } from '../lib/qbxml'
import { upsertCustomerDirectoryPage } from '../lib/qb-customer-directory-write'
import { effectiveRep, filterCustomers, initialsSummary, loadCustomerReps, quickbooksRepForEmail, withReps, type DirectoryCustomer, type RepContext } from '../lib/customer-reps'
import { POST } from '../app/admin/api/customer-reps/route'
import RepCustomersPage from '../app/rep/customers/page'
import RepCustomerPage from '../app/rep/customers/[listId]/page'
import { autoAssignOrder } from '../lib/order-auto-assign'

const ANN = 'ann@ly-usa.com'
const BOB = 'bob@ly-usa.com'
const dir = (o: Partial<Row> = {}): Row => ({ qb_customer_list_id: 'L1', full_name: 'Shop One', company_name: 'Shop One Inc', email: 'one@example.com', phone: '555-0101', sales_rep: null, ...o })

beforeEach(() => {
  state.user = null
  state.tables = {}
  state.writes = []
  state.missing = false
  state.audits = []
  state.repUsers = [
    { id: 'u-ann', email: ANN, app_metadata: { role: 'rep' } },
    { id: 'u-bob', email: BOB, app_metadata: { role: 'rep' } },
  ]
})

describe('QuickBooks Rep field (CustomerRet > SalesRepRef > FullName)', () => {
  const xml = (inner: string) => `<?xml version="1.0"?><QBXML><QBXMLMsgsRs><CustomerQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">${inner}</CustomerQueryRs></QBXMLMsgsRs></QBXML>`
  it('reads the rep initials when present', () => {
    const r = parseCustomerFullQueryRs(xml('<CustomerRet><ListID>ID-1</ListID><FullName>Acme</FullName><SalesRepRef><ListID>80000005-1</ListID><FullName>AN </FullName></SalesRepRef></CustomerRet>'))
    expect(r.customers[0].salesRep).toBe('AN')
  })
  it('is undefined when the customer has no rep (or an empty one)', () => {
    const r = parseCustomerFullQueryRs(xml('<CustomerRet><ListID>ID-1</ListID><FullName>Acme</FullName></CustomerRet><CustomerRet><ListID>ID-2</ListID><FullName>B</FullName><SalesRepRef><ListID>x</ListID></SalesRepRef></CustomerRet>'))
    expect(r.customers.map((c) => c.salesRep)).toEqual([undefined, undefined])
  })
})

describe('upsertCustomerDirectoryPage', () => {
  const customers = [
    { listId: 'ID-1', fullName: 'Acme', email: 'a@acme.com', salesRep: 'AN' },
    { listId: 'ID-2', fullName: 'Beta' },
  ]
  it('writes sales_rep on every row (null when absent), same keys on every row', async () => {
    const r = await upsertCustomerDirectoryPage(fakeDb, customers, 'T')
    expect(r).toEqual({ error: null, salesRepStored: true })
    const rows = state.writes[0].payload as Row[]
    expect(rows.map((x) => x.sales_rep)).toEqual(['AN', null])
    expect(Object.keys(rows[0]).sort()).toEqual(Object.keys(rows[1]).sort())
  })
  it('before migration 0101 still stores the other fields', async () => {
    state.missing = true
    const r = await upsertCustomerDirectoryPage(fakeDb, customers, 'T')
    expect(r).toEqual({ error: null, salesRepStored: false })
    expect(state.writes).toHaveLength(1)
    expect(state.writes[0].payload).toEqual([
      { qb_customer_list_id: 'ID-1', full_name: 'Acme', company_name: null, email: 'a@acme.com', phone: null, pulled_at: 'T' },
      { qb_customer_list_id: 'ID-2', full_name: 'Beta', company_name: null, email: null, phone: null, pulled_at: 'T' },
    ])
  })
})

describe('effective rep', () => {
  const c = (o: Partial<DirectoryCustomer> = {}): DirectoryCustomer => ({ listId: 'L1', fullName: 'Shop', companyName: null, email: 'one@example.com', phone: null, salesRep: 'AN', ...o })
  const ctx = (o: Partial<RepContext> = {}): RepContext => ({ assignments: new Map(), initialsMap: new Map([['AN', ANN]]), profileRepByEmail: new Map([['one@example.com', BOB]]), ...o })
  it('website assignment beats QuickBooks, which beats the website profile', () => {
    expect(effectiveRep(c(), ctx({ assignments: new Map([['L1', BOB]]) }))).toEqual({ email: BOB, source: 'site' })
    expect(effectiveRep(c(), ctx())).toEqual({ email: ANN, source: 'quickbooks' })
    expect(effectiveRep(c({ salesRep: 'ZZ' }), ctx())).toEqual({ email: BOB, source: 'profile' })
    expect(effectiveRep(c({ salesRep: null, email: 'x@example.com' }), ctx())).toBeNull()
  })
  it('matches initials case-insensitively and any address in a multi-email field', () => {
    expect(effectiveRep(c({ salesRep: ' an' }), ctx())?.email).toBe(ANN)
    expect(effectiveRep(c({ salesRep: null, email: 'a@x.com; ONE@example.com' }), ctx())?.email).toBe(BOB)
  })
  it('filters by none / any / a rep / source / search, and summarises initials', () => {
    const list = withReps([c(), c({ listId: 'L2', salesRep: null, email: null, fullName: 'Toy Barn', phone: '(555) 777-1234' })], ctx())
    expect(filterCustomers(list, { rep: 'none' }).map((x) => x.listId)).toEqual(['L2'])
    expect(filterCustomers(list, { rep: 'any' }).map((x) => x.listId)).toEqual(['L1'])
    expect(filterCustomers(list, { rep: ANN, source: 'quickbooks' }).map((x) => x.listId)).toEqual(['L1'])
    expect(filterCustomers(list, { rep: BOB })).toEqual([])
    expect(filterCustomers(list, { q: 'barn' }).map((x) => x.listId)).toEqual(['L2'])
    expect(filterCustomers(list, { q: '7771234' }).map((x) => x.listId)).toEqual(['L2'])
    expect(initialsSummary(list, ctx().initialsMap)).toEqual([{ initials: 'AN', customers: 1, repEmail: ANN }])
  })
})

describe('loadCustomerReps', () => {
  it('flags a missing migration and still lists every customer', async () => {
    state.missing = true
    state.tables.qb_customer_directory = [dir()]
    const r = await loadCustomerReps(fakeDb)
    expect(r.migrationMissing).toBe(true)
    expect(r.customers).toHaveLength(1)
    expect(r.customers[0].rep).toBeNull()
  })
})

describe('/admin/api/customer-reps', () => {
  const post = (body: unknown) => POST(new NextRequest('http://x/admin/api/customer-reps', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))
  beforeEach(() => {
    state.tables.qb_customer_directory = [dir(), dir({ qb_customer_list_id: 'L2', full_name: 'Shop Two', email: 'two@example.com' })]
    state.tables.customers = [{ id: 'c1', email: 'one@example.com' }]
  })

  it('assigns a rep in bulk, updates matching website profiles, and audits', async () => {
    const res = await post({ action: 'assign', listIds: ['L1', 'L2', 'NOPE'], repEmail: ANN.toUpperCase() })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, updated: 2, profilesUpdated: 1 })
    const up = state.writes.find((w) => w.table === 'customer_rep_assignments')!
    expect(up.op).toBe('upsert')
    expect((up.payload as Row[]).map((r) => [r.qb_customer_list_id, r.rep_email, r.set_by])).toEqual([['L1', ANN, 'boss@example.com'], ['L2', ANN, 'boss@example.com']])
    const prof = state.writes.find((w) => w.table === 'customers')!
    expect(prof.payload).toMatchObject({ assigned_rep_email: ANN })
    expect(state.audits[0]).toMatchObject({ action: 'customer_rep_assigned', performed_by: 'boss@example.com' })
  })

  it('clears the website rep without touching profiles', async () => {
    const res = await post({ action: 'assign', listIds: ['L1'], repEmail: null })
    expect(res.status).toBe(200)
    expect(state.writes.map((w) => [w.table, w.op])).toEqual([['customer_rep_assignments', 'delete']])
    expect(state.audits[0]).toMatchObject({ action: 'customer_rep_cleared' })
  })

  it('refuses a non-rep or banned account and unknown customers', async () => {
    state.repUsers[1].banned_until = new Date(Date.now() + 86_400_000).toISOString()
    expect((await post({ action: 'assign', listIds: ['L1'], repEmail: BOB })).status).toBe(400)
    expect((await post({ action: 'assign', listIds: ['L1'], repEmail: 'someone@example.com' })).status).toBe(400)
    expect((await post({ action: 'assign', listIds: ['NOPE'], repEmail: ANN })).status).toBe(400)
    expect((await post({ action: 'assign', listIds: [], repEmail: ANN })).status).toBe(400)
    expect(state.writes).toEqual([])
  })

  it('maps and unmaps QuickBooks initials', async () => {
    expect((await post({ action: 'map', initials: ' an ', repEmail: ANN })).status).toBe(200)
    const mapWrites = () => state.writes.filter((w) => w.table === 'qb_rep_map')
    expect(mapWrites()[0]).toMatchObject({ table: 'qb_rep_map', op: 'upsert', payload: { initials: 'AN', rep_email: ANN } })
    // Reps' answers for the code are settled too (migration 0109, tests/rep-code-questions.test.ts).
    expect(state.writes.filter((w) => w.table === 'rep_code_answers').map((w) => w.op)).toEqual(['update', 'update'])
    expect((await post({ action: 'map', initials: 'AN', repEmail: null })).status).toBe(200)
    expect(mapWrites()[1]).toMatchObject({ table: 'qb_rep_map', op: 'delete', filters: [['eq', 'initials', 'AN']] })
    expect(state.audits.map((a) => a.action)).toEqual(['qb_rep_mapped', 'qb_rep_mapped'])
  })

  it('says to run migration 0101 before it is applied', async () => {
    state.missing = true
    const res = await post({ action: 'map', initials: 'AN', repEmail: ANN })
    expect(res.status).toBe(503)
    expect((await res.json()).error).toMatch(/0101/)
    expect((await post({ action: 'assign', listIds: ['L1'], repEmail: ANN })).status).toBe(503)
  })
})

describe('rep pages', () => {
  const text = (el: ReactElement) => renderToStaticMarkup(el)
  beforeEach(() => {
    state.tables.qb_customer_directory = [
      dir({ sales_rep: 'AN' }),
      dir({ qb_customer_list_id: 'L2', full_name: 'Bob Customer', company_name: null, email: 'two@example.com', sales_rep: 'BK' }),
    ]
    state.tables.qb_rep_map = [{ initials: 'AN', rep_email: ANN }, { initials: 'BK', rep_email: BOB }]
    state.tables.customer_rep_assignments = []
    state.tables.customers = []
    state.tables.order_requests = [{ id: 'o1', reference_code: 'ORD-1', created_at: '2026-12-01T00:00:00Z', status: 'new', subtotal_cents: 1234, customer_email: 'ONE@example.com', dismissed_at: null }]
    state.tables.price_tiers = []
  })

  it('lists only the signed-in rep’s customers', async () => {
    state.user = { id: 'u-ann', email: ANN }
    const html = text(await RepCustomersPage({ searchParams: Promise.resolve({}) }))
    expect(html).toContain('Shop One Inc')
    expect(html).not.toContain('Bob Customer')
    // Missing-info flags: '555-0101' has no area code.
    expect(html).toContain('No phone')
    expect(html).not.toContain('No email')
    expect(html).toContain('Missing email or phone (1)')
  })

  it('"Missing email or phone" lists only customers lacking one', async () => {
    state.user = { id: 'u-ann', email: ANN }
    state.tables.qb_customer_directory.push(dir({ qb_customer_list_id: 'L5', full_name: 'Full Co', company_name: 'Full Co', email: 'full@example.com', phone: '(559) 010-0105', sales_rep: 'AN' }))
    const all = text(await RepCustomersPage({ searchParams: Promise.resolve({}) }))
    expect(all).toContain('Full Co')
    const only = text(await RepCustomersPage({ searchParams: Promise.resolve({ missing: '1' }) }))
    expect(only).toContain('Shop One Inc')
    expect(only).not.toContain('Full Co')
  })

  it('with invoice history: last invoice per customer and the gone-quiet filters (migration 0105)', async () => {
    state.user = { id: 'u-ann', email: ANN }
    // Before the first invoice pull: no filters, a note instead.
    expect(text(await RepCustomersPage({ searchParams: Promise.resolve({}) }))).toContain('appear once the office pulls invoice history')
    state.tables.qb_customer_directory.push(dir({ qb_customer_list_id: 'L3', full_name: 'Quiet Co', company_name: 'Quiet Co', email: 'q@example.com', sales_rep: 'AN' }))
    state.tables.qb_customer_directory.push(dir({ qb_customer_list_id: 'L4', full_name: 'Never Co', company_name: 'Never Co', email: 'n@example.com', sales_rep: 'AN' }))
    state.tables.qb_invoice_pull_state = [{ id: 1, completed_at: '2026-12-08T00:00:00Z' }]
    const recent = new Date(Date.now() - 5 * 864e5).toISOString().slice(0, 10)
    const old = new Date(Date.now() - 120 * 864e5).toISOString().slice(0, 10)
    state.tables.qb_invoices = [
      { txn_id: 'A', customer_list_id: 'L1', txn_date: recent, subtotal_cents: 10000 },
      { txn_id: 'B', customer_list_id: 'L3', txn_date: old, subtotal_cents: 250000 },
      { txn_id: 'C', customer_list_id: 'L2', txn_date: old, subtotal_cents: 1 }, // Bob's customer: never shown to Ann
    ]
    const all = text(await RepCustomersPage({ searchParams: Promise.resolve({}) }))
    expect(all).toContain('Gone quiet 90+ days')
    expect(all).toMatch(/Last invoice [A-Z][a-z]{2} \d+, \d{4} \(5 days\)/)
    expect(all).toContain('$2,500')
    expect(all).toContain('No invoices in 12 months')
    const quiet = text(await RepCustomersPage({ searchParams: Promise.resolve({ quiet: '90' }) }))
    expect(quiet).toContain('Quiet Co')
    expect(quiet).not.toContain('Shop One Inc')
    expect(quiet).not.toContain('Never Co')
    expect(quiet).not.toContain('Bob Customer')
    const none = text(await RepCustomersPage({ searchParams: Promise.resolve({ quiet: 'none' }) }))
    expect(none).toContain('Never Co')
    expect(none).not.toContain('Quiet Co')
    // The customer page shows the 12-month summary.
    expect(text(await RepCustomerPage({ params: Promise.resolve({ listId: 'L3' }) }))).toMatch(/1 invoice, \$2,500 · last on .* \(120 days ago\)/)
  })

  it('opens their own customer with order history, 404s anyone else’s', async () => {
    state.user = { id: 'u-ann', email: ANN }
    const html = text(await RepCustomerPage({ params: Promise.resolve({ listId: 'L1' }) }))
    expect(html).toContain('ORD-1')
    expect(html).toContain('12.34')
    // "Start an order" carries this customer's first email and the rep.
    expect(html).toContain(`START[Shop One Inc|one@example.com|${ANN}|-]`)
    expect(html).toContain('Your saved orders for this customer')
    await expect(RepCustomerPage({ params: Promise.resolve({ listId: 'L2' }) })).rejects.toThrow('NEXT_NOT_FOUND')
    await expect(RepCustomerPage({ params: Promise.resolve({ listId: 'NOPE' }) })).rejects.toThrow('NEXT_NOT_FOUND')
    state.user = null
    await expect(RepCustomerPage({ params: Promise.resolve({ listId: 'L1' }) })).rejects.toThrow('NEXT_NOT_FOUND')
  })

  it('a site assignment moves the customer to the new rep', async () => {
    state.tables.customer_rep_assignments = [{ qb_customer_list_id: 'L1', rep_email: BOB }]
    state.user = { id: 'u-ann', email: ANN }
    await expect(RepCustomerPage({ params: Promise.resolve({ listId: 'L1' }) })).rejects.toThrow('NEXT_NOT_FOUND')
    state.user = { id: 'u-bob', email: BOB }
    expect(text(await RepCustomerPage({ params: Promise.resolve({ listId: 'L1' }) }))).toContain('ORD-1')
  })

  it('shows a friendly empty state before migration 0101', async () => {
    state.missing = true
    state.user = { id: 'u-ann', email: ANN }
    expect(text(await RepCustomersPage({ searchParams: Promise.resolve({}) }))).toContain('No customers are assigned to you yet')
  })
})

describe('order auto-assignment uses the QuickBooks rep', () => {
  beforeEach(() => {
    state.tables.qb_customer_directory = [dir({ email: 'one@example.com, buyer_2@example.com', sales_rep: 'AN' }), dir({ qb_customer_list_id: 'L9', email: 'buyerX2@example.com', sales_rep: 'BK' })]
    state.tables.qb_rep_map = [{ initials: 'AN', rep_email: ANN }, { initials: 'BK', rep_email: BOB }]
    state.tables.customer_rep_assignments = []
    state.tables.customers = [{ email: 'buyer_2@example.com', assigned_rep_email: null }]
    state.tables.order_requests = [{ id: 'o1', reference_code: 'ORD-1', customer_email: 'Buyer_2@example.com', placed_by_rep: null, rep_user_id: null, assigned_rep_email: null }]
  })

  it('when the website profile has no rep', async () => {
    expect(await quickbooksRepForEmail(fakeDb, 'buyer_2@example.com')).toBe(ANN)
    await autoAssignOrder(fakeDb as never, 'o1')
    const w = state.writes.find((x) => x.table === 'order_requests')!
    expect(w.payload).toMatchObject({ assigned_rep_email: ANN })
    expect(state.audits[0]).toMatchObject({ performed_by: 'auto (customer rep)' })
  })

  it('the website profile rep still wins', async () => {
    state.tables.customers = [{ email: 'buyer_2@example.com', assigned_rep_email: BOB }]
    await autoAssignOrder(fakeDb as never, 'o1')
    expect(state.writes.find((x) => x.table === 'order_requests')!.payload).toMatchObject({ assigned_rep_email: BOB })
  })

  it('returns null (never throws) before migration 0101', async () => {
    state.missing = true
    expect(await quickbooksRepForEmail(fakeDb, 'buyer_2@example.com')).toBeNull()
  })
})
