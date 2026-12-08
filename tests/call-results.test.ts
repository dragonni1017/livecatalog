import { describe, expect, it } from 'vitest'
import { resultsFor, tally, tallyBy, type Invoice } from '../lib/call-results'
import type { Followup } from '../lib/followups'

// /admin/call-results (lib/call-results.ts): a call "worked" when the customer
// had a QuickBooks invoice within 30 days of it; younger calls with none yet
// are waiting, not misses.

const now = new Date('2026-12-08T12:00:00Z')
const call = (id: string, listId: string, at: string, by = 'ann@x.com', outcome: Followup['outcome'] = 'reached'): Followup => ({ id, qb_customer_list_id: listId, outcome, note: null, logged_by: by, logged_at: at })
const inv = (date: string, cents: number): Invoice => ({ txn_date: date, subtotal_cents: cents })
const invoices = new Map<string, Invoice[]>([
  ['A', [inv('2026-09-01', 999), inv('2026-10-20', 5000), inv('2026-10-28', 2500), inv('2026-12-01', 7000)]],
  ['B', [inv('2026-08-01', 100)]],
])

describe('resultsFor', () => {
  it('counts the invoices from the call day to 30 days after', () => {
    const [r] = resultsFor([call('1', 'A', '2026-10-15T18:00:00Z')], invoices, now)
    expect(r.won).toEqual({ firstDate: '2026-10-20', cents: 7500 }) // not 09-01 (before), not 12-01 (after day 30)
    expect(r.waiting).toBe(false)
  })
  it('an invoice on the day of the call counts', () => {
    expect(resultsFor([call('1', 'A', '2026-10-20T09:00:00Z')], invoices, now)[0].won?.firstDate).toBe('2026-10-20')
  })
  it('no invoice: a miss once 30 days have passed, waiting before', () => {
    const [old, recent] = resultsFor([call('1', 'B', '2026-10-01T00:00:00Z'), call('2', 'B', '2026-11-25T00:00:00Z')], invoices, now)
    expect([old.won, old.waiting]).toEqual([null, false])
    expect([recent.won, recent.waiting]).toEqual([null, true])
  })
})

describe('tally', () => {
  const rs = resultsFor([
    call('1', 'A', '2026-10-15T00:00:00Z', 'ann@x.com', 'will_order'), // won
    call('2', 'B', '2026-10-01T00:00:00Z', 'ann@x.com', 'no_answer'), // miss
    call('3', 'B', '2026-11-25T00:00:00Z', 'bob@x.com', 'left_message'), // waiting
    call('4', 'A', '2026-11-20T00:00:00Z', 'bob@x.com', 'reached'), // won (12-01)
  ], invoices, now)
  it('won rate leaves waiting calls out', () => {
    expect(tally(rs)).toEqual({ calls: 4, customers: 2, won: 2, wonCents: 14500, waiting: 1, rate: 2 / 3 })
  })
  it('by caller and by outcome', () => {
    expect(tallyBy(rs, (r) => r.call.logged_by).map(([k, t]) => [k, t.calls, t.won, t.waiting, t.rate])).toEqual([
      ['ann@x.com', 2, 1, 0, 0.5],
      ['bob@x.com', 2, 1, 1, 1],
    ])
    expect(Object.fromEntries(tallyBy(rs, (r) => r.call.outcome).map(([k, t]) => [k, t.won]))).toEqual({ will_order: 1, no_answer: 0, left_message: 0, reached: 1 })
  })
  it('nothing decided yet: no rate', () => {
    expect(tally(resultsFor([call('1', 'B', '2026-12-07T00:00:00Z')], invoices, now)).rate).toBeNull()
  })
})
