import { describe, expect, it } from 'vitest'
import { buildPlan, isShelfCheck, paceSeconds, sessionSuggestion, sharePct, valuesPerDay, type PlanProduct } from '../lib/count-plan'

const now = new Date('2026-12-22T12:00:00Z')
const p = (id: string, o: Partial<PlanProduct> = {}): PlanProduct => ({
  id, sku: id.toUpperCase(), name: `Item ${id}`, category: 'Plush', stock: 1000, ratePerDay: 1, unitCents: 100, lastCounted: null, countFirst: true, ...o,
})

describe('valuesPerDay', () => {
  it('pieces per day x wholesale price per piece; no price -> the category median', () => {
    const v = valuesPerDay([
      p('a', { ratePerDay: 10, unitCents: 50 }),
      p('b', { ratePerDay: 2, unitCents: 150 }),
      p('c', { ratePerDay: 4, unitCents: null }),               // Plush median 100
      p('d', { ratePerDay: 1, unitCents: null, category: 'New' }), // no priced product in it: overall median 100
    ])
    expect([...v.values()]).toEqual([500, 300, 400, 100])
  })
})

describe('buildPlan', () => {
  it('shelf checks (never counted, at 0 or blank) are their own sessions, ranked with the rest by value', () => {
    const plan = buildPlan([
      p('a', { stock: 0, ratePerDay: 1 }),
      p('b', { stock: null, ratePerDay: 5 }),
      p('c', { ratePerDay: 50 }),                            // 1000: a category session
    ], new Set(), now)
    expect(plan.sessions.map((s) => [s.label, s.productIds])).toEqual([['Plush · best sellers', ['c']], ['Shelf check 1', ['b', 'a']]])
    expect(plan.shelfChecks).toBe(2)
    expect(isShelfCheck(p('x', { stock: 0, countFirst: false }))).toBe(false) // counted at a real 0
  })

  it('a shelf check worth more than a category session goes first; parts of a group stay in order', () => {
    const plan = buildPlan([
      p('s0', { stock: 0, ratePerDay: 20 }), p('s1', { stock: 0, ratePerDay: 1 }), p('s2', { stock: 0, ratePerDay: 1 }), // shelf 1 = 2100, shelf 2 = 100
      p('c', { ratePerDay: 5 }),                                                                                       // Plush = 500
    ], new Set(), now, 2)
    expect(plan.sessions.map((s) => s.label)).toEqual(['Shelf check 1', 'Plush · best sellers', 'Shelf check 2'])
  })

  it('big categories split into sessions of the best sellers; sessions ranked by value, parts in order', () => {
    const plush = Array.from({ length: 5 }, (_, i) => p(`p${i}`, { ratePerDay: 10 - i }))           // 10,9,8,7,6
    const pens = Array.from({ length: 2 }, (_, i) => p(`n${i}`, { category: 'Pens', ratePerDay: 8 })) // 8,8
    const plan = buildPlan([...plush, ...pens], new Set(), now, 2)
    expect(plan.sessions.map((s) => `${s.label}=${s.valuePerDay}`)).toEqual([
      'Plush · best sellers 1=1900', 'Pens · best sellers=1600', 'Plush · best sellers 2=1500', 'Plush · best sellers 3=600',
    ])
    expect(plan.sessions[0].productIds).toEqual(['p0', 'p1'])
    expect(plan.sessions.map((s) => [s.part, s.parts])).toEqual([[1, 3], [1, 1], [2, 3], [3, 3]])
  })

  it('coverage: value on known stock (counted, or never counted on real stock) over all selling value; sessions reach 100%', () => {
    const plan = buildPlan([
      p('a', { ratePerDay: 3, countFirst: false, stock: 40, lastCounted: '2026-12-01T10:00:00Z' }), // counted: 300
      p('b', { ratePerDay: 1, countFirst: false, stock: 40, lastCounted: '2026-08-01T10:00:00Z' }), // stale: due again, 100
      p('c', { ratePerDay: 6 }),                                                                   // placeholder: 600
      p('e', { ratePerDay: 2, countFirst: false, stock: 300 }),                                    // real stock, trusted: 200
      p('d', { ratePerDay: 0 }),                                                                   // doesn't sell: not planned
    ], new Set(), now)
    expect([plan.totalValue, plan.countedValue, plan.knownValue]).toEqual([1200, 300, 500])
    expect(plan.coverage).toBeCloseTo(500 / 1200)
    expect(plan.sessions.map((s) => [s.productIds, s.coverageAfter])).toEqual([[['c', 'b'], 1]])
    expect(plan.toCount).toBe(2)
  })

  it('products on an open count are left out (being counted)', () => {
    const plan = buildPlan([p('a'), p('b')], new Set(['a']), now)
    expect(plan.sessions.flatMap((s) => s.productIds)).toEqual(['b'])
    expect(plan.onOpenCount).toBe(1)
  })

  it('never counted with real stock (not a placeholder) is trusted, like the reorder report', () => {
    expect(buildPlan([p('a', { countFirst: false, stock: 300 })], new Set(), now).sessions).toEqual([])
  })
})

describe('paceSeconds', () => {
  const at = (sec: number) => new Date(Date.parse('2026-12-22T10:00:00Z') + sec * 1000).toISOString()
  it('median gap between counted products; breaks over 10 minutes ignored; needs 10 gaps', () => {
    const count = [0, 20, 40, 70, 90, 2000, 2030, 2050, 2080, 2100, 2120, 2150].map(at) // one 1910 s break
    expect(paceSeconds([count])).toBe(20)
    expect(paceSeconds([count.slice(0, 5)])).toBeNull()
  })
})

describe('sharePct / sessionSuggestion', () => {
  it('share of sales value, rounded for reading', () => {
    expect([sharePct(365, 1000), sharePct(41, 1000), sharePct(0.5, 1000), sharePct(0, 1000), sharePct(5, 0)]).toEqual(['37%', '4.1%', '<0.1%', '0%', '0%'])
  })
  it('a session as a Count next button: its products and what it adds', () => {
    const plan = buildPlan([p('a', { ratePerDay: 3 }), p('b', { ratePerDay: 1 })], new Set(), now)
    expect(sessionSuggestion(plan.sessions[0], plan.totalValue)).toEqual({
      kind: 'session', id: 'Plush · best sellers', label: 'Plush · best sellers', uncounted: 2, productIds: ['a', 'b'], detail: '2 products · adds 100% of sales',
    })
  })
})
