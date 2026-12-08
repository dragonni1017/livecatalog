import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// Follow-up calls (migration 0107): the rules, the admin and rep routes (a
// rep only for their own customers), the latest call per customer, and the
// gone-quiet CSV's call columns.

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  user: null as { email: string; app_metadata: { role?: string } } | null,
  missing: false,
  allow: true,
  n: 0,
}))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => st.user, getActorEmail: async () => 'boss@example.com' }))
vi.mock('../lib/rate-limit', () => ({ createRateLimiter: () => ({ hit: async () => st.allow }) }))
vi.mock('../lib/supabase', () => {
  function q(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    let op = 'select'
    let payload: Row | null = null
    let single = false
    const run = () => {
      if (st.missing && table === 'customer_followups') return { data: null, error: { code: 'PGRST205', message: 'Could not find the table' } }
      const rows = (st.tables[table] ??= [])
      if (op === 'insert') {
        const r = { id: `f${++st.n}`, logged_at: new Date(Date.UTC(2026, 11, 8, 12, st.n)).toISOString(), ...payload }
        rows.push(r)
        return { data: single ? r : [r], error: null }
      }
      const hit = rows.filter((r) => filters.every((f) => f(r)))
      if (table === 'customer_followups') hit.sort((a, b) => String(b.logged_at).localeCompare(String(a.logged_at)))
      return { data: single ? hit[0] ?? null : hit, error: null }
    }
    const b: Record<string, unknown> = {
      select: () => b, order: () => b, limit: () => b, range: () => b,
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
      in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return b },
      insert: (p: Row) => { op = 'insert'; payload = p; return b },
      single: async () => { single = true; return run() },
      maybeSingle: async () => { single = true; return run() },
      then: (res: (v: unknown) => void) => res(run()),
    }
    return b
  }
  return { getAdminClient: () => ({ from: q }) }
})

const { validateFollowup, calledWithin, ago, loadLatestFollowups, OUTCOME_LABEL } = await import('../lib/followups')
const { quietCsv } = await import('../lib/gone-quiet')
const { POST: adminPost } = await import('../app/admin/api/followups/route')
const { POST: repPost } = await import('../app/rep/api/followups/route')
const { getAdminClient } = await import('../lib/supabase')
const req = (body: unknown) => new NextRequest('http://x/api', { method: 'POST', body: JSON.stringify(body) })
const ANN = 'ann@ly-usa.com'

beforeEach(() => {
  st.user = { email: ANN, app_metadata: { role: 'rep' } }
  st.missing = false
  st.allow = true
  st.n = 0
  st.tables = {
    qb_customer_directory: [
      { qb_customer_list_id: 'L1', full_name: 'Shop One', company_name: null, email: 'one@x.com', phone: null, sales_rep: 'AN' },
      { qb_customer_list_id: 'L2', full_name: 'Bob Shop', company_name: null, email: 'two@x.com', phone: null, sales_rep: 'BK' },
    ],
    qb_rep_map: [{ initials: 'AN', rep_email: ANN }, { initials: 'BK', rep_email: 'bob@ly-usa.com' }],
    customer_rep_assignments: [],
    customers: [],
    customer_followups: [],
  }
})

describe('rules', () => {
  it('validates the outcome and note', () => {
    expect(validateFollowup({ listId: 'L1', outcome: 'will_order', note: '  Next week  ' })).toEqual({ ok: true, listId: 'L1', outcome: 'will_order', note: 'Next week' })
    expect(validateFollowup({ listId: 'L1', outcome: 'reached' })).toMatchObject({ ok: true, note: null })
    expect(validateFollowup({ listId: 'L1', outcome: 'maybe' })).toMatchObject({ ok: false })
    expect(validateFollowup({ listId: 'L1', outcome: 'other' })).toEqual({ ok: false, error: 'Add a note for "Other".' })
    expect(validateFollowup({ outcome: 'reached' })).toMatchObject({ ok: false })
    expect(validateFollowup({ listId: 'L1', outcome: 'reached', note: 'x'.repeat(1001) })).toMatchObject({ ok: false })
  })
  it('recent-call window and "ago"', () => {
    const now = new Date('2026-12-20T00:00:00Z')
    const f = (iso: string) => ({ id: 'x', qb_customer_list_id: 'L1', outcome: 'reached' as const, note: null, logged_by: 'a', logged_at: iso })
    expect([calledWithin(f('2026-12-10T00:00:00Z'), 14, now), calledWithin(f('2026-12-01T00:00:00Z'), 14, now), calledWithin(undefined, 14, now)]).toEqual([true, false, false])
    expect([ago('2026-12-20T00:00:00Z', now), ago('2026-12-19T00:00:00Z', now), ago('2026-12-15T00:00:00Z', now)]).toEqual(['today', 'yesterday', '5 days ago'])
  })
})

describe('routes', () => {
  it('admin logs a call for any QuickBooks customer', async () => {
    const res = await adminPost(req({ listId: 'L2', outcome: 'left_message', note: 'voicemail' }))
    expect(res.status).toBe(200)
    expect(st.tables.customer_followups[0]).toMatchObject({ qb_customer_list_id: 'L2', outcome: 'left_message', note: 'voicemail', logged_by: 'boss@example.com' })
    expect((await adminPost(req({ listId: 'NOPE', outcome: 'reached' }))).status).toBe(404)
    expect((await adminPost(req({ listId: 'L1', outcome: 'bad' }))).status).toBe(400)
  })
  it('a rep logs calls for their own customers only', async () => {
    expect((await repPost(req({ listId: 'L1', outcome: 'will_order' }))).status).toBe(200)
    expect(st.tables.customer_followups.map((f) => [f.qb_customer_list_id, f.logged_by])).toEqual([['L1', ANN]])
    expect((await repPost(req({ listId: 'L2', outcome: 'reached' }))).status).toBe(404)
    st.allow = false
    expect((await repPost(req({ listId: 'L1', outcome: 'reached' }))).status).toBe(429)
    st.user = { email: 'buyer@x.com', app_metadata: {} }
    expect((await repPost(req({ listId: 'L1', outcome: 'reached' }))).status).toBe(403)
    expect(st.tables.customer_followups).toHaveLength(1)
  })
  it('before migration 0107: 503, and the pages see "not available"', async () => {
    st.missing = true
    expect((await adminPost(req({ listId: 'L1', outcome: 'reached' }))).status).toBe(503)
    expect((await repPost(req({ listId: 'L1', outcome: 'reached' }))).status).toBe(503)
    expect(await loadLatestFollowups(getAdminClient(), ['L1'])).toEqual({ available: false, byId: new Map() })
  })
})

describe('latest call and the CSV', () => {
  it('keeps the newest call per customer', async () => {
    await adminPost(req({ listId: 'L1', outcome: 'no_answer' }))
    await adminPost(req({ listId: 'L1', outcome: 'will_order', note: 'Friday' }))
    await adminPost(req({ listId: 'L2', outcome: 'not_interested' }))
    const r = await loadLatestFollowups(getAdminClient(), ['L1', 'L2', 'L3'])
    expect(r.available).toBe(true)
    expect([...r.byId].map(([k, f]) => [k, f.outcome, f.note]).sort()).toEqual([['L1', 'will_order', 'Friday'], ['L2', 'not_interested', null]])
  })
  it('the gone-quiet CSV gains last-call columns when asked', () => {
    const row = { listId: 'L1', name: 'Shop One', code: 'AN', rep: ANN, last: '2026-09-01', days: 98, count: 2, totalCents: 1000, email: null, phone: null }
    const csv = quietCsv([row, { ...row, listId: 'L2' }], (id) => (id === 'L1' ? { date: '2026-12-08', outcome: OUTCOME_LABEL.will_order, by: ANN, note: 'Friday, maybe' } : null)).split('\r\n')
    expect(csv[0].endsWith('Last call,Call outcome,Called by,Call note')).toBe(true)
    expect(csv[1].endsWith(`2026-12-08,Will order,${ANN},"Friday, maybe"`)).toBe(true)
    expect(csv[2].endsWith(',,,,')).toBe(true)
    expect(quietCsv([row]).split('\r\n')[0].endsWith('QuickBooks ListID')).toBe(true)
  })
})
