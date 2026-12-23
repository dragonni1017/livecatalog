import { describe, expect, it, vi } from 'vitest'
import { EMPTY_DASHBOARD, loadDashboard } from '../lib/admin-dashboard-load'

// A stand-in Supabase client: any query chain resolves to the same result;
// .from(table) throws for the tables listed in `broken`.
function fakeDb(broken: string[], result = { data: [] as unknown[], error: null, count: 7 }) {
  const chain: unknown = new Proxy(function () {}, {
    get: (_t, prop) => (prop === 'then' ? (ok: (v: unknown) => void) => ok(result) : chain),
    apply: () => chain,
  })
  return new Proxy({}, {
    get: (_t, prop) => (prop === 'from'
      ? (table: string) => { if (broken.includes(table)) throw new Error(`${table} is down`); return chain }
      : chain),
  }) as never
}

describe('loadDashboard', () => {
  it('one failing part hides only its own card; the counts after it still load', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const d = await loadDashboard(fakeDb(['price_review_items', 'order_requests']))
    expect(d.pricesToReview).toBe(0)              // broken
    expect([d.qbPending, d.waiting]).toEqual([0, null]) // broken
    expect(d.fakeStock).toBe(7)                   // after them, still loaded
    expect(d.countsToApply).toBe(0)               // data [] -> 0
    expect(err.mock.calls.map((c) => String(c[0]))).toEqual(expect.arrayContaining(['[admin dashboard] prices failed:', '[admin dashboard] qbPending failed:']))
    err.mockRestore()
  })
  it('the empty dashboard has every field', () => {
    expect(Object.keys(EMPTY_DASHBOARD).length).toBe(30)
  })
})

describe('Approved orders not in QuickBooks (qbPending)', () => {
  it('counts only Converted orders not keyed after an hour, not unreviewed requests', async () => {
    const { dashboardParts } = await import('../lib/admin-dashboard-load')
    const calls: string[] = []
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'is', 'or', 'limit', 'neq']) chain[m] = (...a: unknown[]) => { calls.push(`${m}(${a.map((x) => JSON.stringify(x)).join(',')})`); return chain }
    chain.then = (ok: (v: unknown) => void) => ok({ count: 2, error: null })
    const db = { from: (t: string) => { calls.push(`from(${t})`); return chain } } as never
    const now = new Date('2026-12-23T19:00:00Z')
    expect(await dashboardParts(db, now).qbPending()).toBe(2)
    expect(calls).toEqual(expect.arrayContaining([
      'from(order_requests)', 'eq("status","converted")', 'eq("entered_in_qb",false)', 'is("dismissed_at",null)',
      'or("status_changed_at.lt.2026-12-23T18:00:00.000Z,status_changed_at.is.null")',
    ]))
    expect(calls.some((c) => c.startsWith('neq('))).toBe(false)
  })
})
