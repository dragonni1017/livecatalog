import { describe, expect, it } from 'vitest'
import { last30ByCustomer, repSales, type InvoiceRow } from '../lib/rep-sales'
import { repActivity } from '../lib/rep-activity'

// A rep's own sales numbers (lib/rep-sales.ts).

const I = (cust: string, date: string, dollars: number | null): InvoiceRow => ({ customer_list_id: cust, txn_date: date, subtotal_cents: dollars === null ? null : dollars * 100 })
const names = new Map([['a', 'Ace Gifts'], ['b', 'Bee Shop'], ['c', 'Cee Store']])

describe('repSales', () => {
  // 2026-12-09 noon UTC = Dec 9 in Los Angeles.
  const now = new Date('2026-12-09T20:00:00Z')

  it('month to date vs the same days last month, 30 vs 30, 12 months; future dates ignored', () => {
    const s = repSales(
      [
        I('a', '2026-12-01', 100), I('a', '2026-12-09', 50), // this month
        I('b', '2026-11-05', 30), I('b', '2026-11-09', 20), I('b', '2026-11-10', 999), // Nov 1-9 counts, Nov 10 doesn't
        I('c', '2026-10-15', 70), // 55 days ago: the 30 before
        I('c', '2025-12-20', 5), // still in the 12-month total
        I('a', '2026-12-10', 1000), // tomorrow: ignored
        I('a', '2026-12-02', null), // no subtotal: 0
      ],
      names,
      now,
    )
    expect(s).toMatchObject({
      today: '2026-12-09',
      monthToDateCents: 15000,
      lastMonthSameDaysCents: 5000,
      last30Cents: 15000 + 99900, // Dec 1-9 and Nov 10 (within 30 days)
      prior30Cents: 7000 + 5000, // Oct 15 and Nov 5-9 fall 30-59 days back
      total12Cents: 15000 + 104900 + 7000 + 500,
    })
  })

  it('uses Los Angeles dates: early UTC morning on the 1st is still last month there', () => {
    const s = repSales([I('a', '2026-11-30', 10), I('a', '2026-12-01', 20)], names, new Date('2026-12-01T05:00:00Z'))
    expect([s.today, s.monthToDateCents]).toEqual(['2026-11-30', 1000])
  })

  it('a short last month is clamped (Mar 31 compares to Feb 1-28)', () => {
    const s = repSales([I('a', '2026-02-28', 40), I('a', '2026-03-31', 10)], names, new Date('2026-03-31T20:00:00Z'))
    expect([s.monthToDateCents, s.lastMonthSameDaysCents]).toEqual([1000, 4000])
  })

  it('January compares to December of the year before', () => {
    const s = repSales([I('a', '2025-12-03', 25)], names, new Date('2026-01-05T20:00:00Z'))
    expect(s.lastMonthSameDaysCents).toBe(2500)
  })

  it('top customers by 90 days; risers and drops vs the 90 before, named', () => {
    const s = repSales(
      [
        I('a', '2026-11-01', 500), I('a', '2026-07-01', 100), // up 400
        I('b', '2026-11-20', 50), I('b', '2026-08-01', 300), // down 250
        I('c', '2026-12-01', 200), // new: up 200
      ],
      names,
      now,
    )
    expect(s.top.map((t) => [t.name, t.cents])).toEqual([['Ace Gifts', 50000], ['Cee Store', 20000], ['Bee Shop', 5000]])
    expect(s.risers.map((r) => [r.name, r.changeCents])).toEqual([['Ace Gifts', 40000], ['Cee Store', 20000]])
    expect(s.drops.map((r) => [r.name, r.earlierCents, r.recentCents])).toEqual([['Bee Shop', 30000, 5000]])
  })
})

describe('Rep activity 30-day sales', () => {
  it('sums each rep’s customers over the last 30 days', () => {
    const now = new Date('2026-12-09T20:00:00Z')
    const sales30 = last30ByCustomer([I('a', '2026-12-01', 10), I('a', '2026-11-01', 99), I('b', '2026-11-20', 5), I('c', '2026-12-05', 7)], now)
    expect([...sales30]).toEqual([['a', 1000], ['b', 500], ['c', 700]])
    const { rows } = repActivity({
      customers: [{ listId: 'a', rep: 'ann@x.co' }, { listId: 'b', rep: 'ann@x.co' }, { listId: 'c', rep: null }],
      activity: new Map(), calls: [], latestCall: new Map(), saved: [], repLogins: ['ann@x.co'], sales30, quietDays: 60, now,
    })
    expect(rows[0]).toMatchObject({ rep: 'ann@x.co', sales30Cents: 1500 })
  })
})
