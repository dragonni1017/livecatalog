import { describe, expect, it } from 'vitest'
import { repActivity, type RepActivityInput } from '../lib/rep-activity'

// Rep activity for the office (/admin/rep-activity, lib/rep-activity.ts).

const now = new Date('2026-12-09T18:00:00Z')
const daysAgo = (n: number) => new Date(now.getTime() - n * 864e5).toISOString()
const day = (n: number) => daysAgo(n).slice(0, 10)
const act = (lastDaysAgo: number, count = 3) => ({ last: day(lastDaysAgo), count, totalCents: 1000 })

function input(over: Partial<RepActivityInput> = {}): RepActivityInput {
  return {
    customers: [
      { listId: 'A1', rep: 'ann@ly-usa.com' }, // quiet 100 days, called 3 days ago
      { listId: 'A2', rep: 'ann@ly-usa.com' }, // quiet 70 days, called 20 days ago (too long)
      { listId: 'A3', rep: 'ann@ly-usa.com' }, // bought 10 days ago
      { listId: 'A4', rep: 'ANN@ly-usa.com' }, // no invoices this year
      { listId: 'B1', rep: 'bo@ly-usa.com' }, // quiet 65 days, never called
      { listId: 'N1', rep: null }, // no rep, quiet
      { listId: 'N2', rep: null },
    ],
    activity: new Map([['A1', act(100)], ['A2', act(70)], ['A3', act(10)], ['B1', act(65)], ['N1', act(80)]]),
    calls: [
      { qb_customer_list_id: 'A1', outcome: 'will_order', logged_by: 'ann@ly-usa.com', logged_at: daysAgo(3) },
      { qb_customer_list_id: 'A2', outcome: 'no_answer', logged_by: 'Ann@ly-usa.com', logged_at: daysAgo(20) },
      { qb_customer_list_id: 'X9', outcome: 'reached', logged_by: 'cy@ly-usa.com', logged_at: daysAgo(1) },
      { qb_customer_list_id: 'X9', outcome: 'reached', logged_by: 'cy@ly-usa.com', logged_at: daysAgo(40) }, // outside 30 days
    ],
    latestCall: new Map([['A1', { logged_at: daysAgo(3) }], ['A2', { logged_at: daysAgo(20) }]]),
    saved: [
      { owner_email: 'bo@ly-usa.com', updated_at: daysAgo(9) },
      { owner_email: 'bo@ly-usa.com', updated_at: daysAgo(2) },
    ],
    repLogins: ['ann@ly-usa.com', 'bo@ly-usa.com', 'cy@ly-usa.com', 'dee@ly-usa.com'],
    quietDays: 60,
    now,
    ...over,
  }
}

describe('repActivity', () => {
  it('counts each rep’s customers, bought, quiet and quiet-but-called (case-insensitive emails)', () => {
    const { rows } = repActivity(input())
    const ann = rows.find((r) => r.rep === 'ann@ly-usa.com')!
    expect(ann).toMatchObject({ hasLogin: true, customers: 4, bought: 3, quiet: 2, quietCalled: 1 })
    expect(rows.find((r) => r.rep === 'bo@ly-usa.com')).toMatchObject({ customers: 1, bought: 1, quiet: 1, quietCalled: 0 })
  })

  it('calls this week and in 30 days, "will order", last call; older calls ignored', () => {
    const { rows } = repActivity(input())
    expect(rows.find((r) => r.rep === 'ann@ly-usa.com')).toMatchObject({ callsWeek: 1, calls30: 2, willOrder30: 1, lastCall: daysAgo(3) })
    expect(rows.find((r) => r.rep === 'cy@ly-usa.com')).toMatchObject({ customers: 0, callsWeek: 1, calls30: 1, lastCall: daysAgo(1) })
  })

  it('open saved orders with the oldest', () => {
    expect(repActivity(input()).rows.find((r) => r.rep === 'bo@ly-usa.com')).toMatchObject({ openSaved: 2, oldestSaved: daysAgo(9) })
  })

  it('every rep login gets a row, even with nothing; most customers first', () => {
    const { rows } = repActivity(input())
    expect(rows.map((r) => r.rep)).toEqual(['ann@ly-usa.com', 'bo@ly-usa.com', 'cy@ly-usa.com', 'dee@ly-usa.com'])
    expect(rows[3]).toMatchObject({ customers: 0, calls30: 0, openSaved: 0, lastCall: null, oldestSaved: null })
  })

  it('customers pointed at an address with no rep login still show, flagged', () => {
    const { rows } = repActivity(input({ customers: [{ listId: 'Z1', rep: 'gone@ly-usa.com' }] }))
    expect(rows.find((r) => r.rep === 'gone@ly-usa.com')).toMatchObject({ hasLogin: false, customers: 1 })
  })

  it('customers with no rep are counted separately, with how many went quiet', () => {
    expect(repActivity(input())).toMatchObject({ unassigned: 2, unassignedQuiet: 1 })
  })

  it('90 days: fewer quiet', () => {
    const { rows } = repActivity(input({ quietDays: 90 }))
    expect(rows.find((r) => r.rep === 'ann@ly-usa.com')).toMatchObject({ quiet: 1, quietCalled: 1 })
    expect(rows.find((r) => r.rep === 'bo@ly-usa.com')).toMatchObject({ quiet: 0 })
  })
})
