import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { buildPlan, hoursToCoverage, sessionMinutes, type PlanProduct } from '../lib/count-plan'
import { planXlsx, sheetName } from '../lib/count-plan-xlsx'

const now = new Date('2026-12-22T12:00:00Z')
const p = (id: string, o: Partial<PlanProduct> = {}): PlanProduct => ({
  id, sku: id.toUpperCase(), name: `Item ${id}`, category: 'Floral Supplies', stock: 1000, ratePerDay: 1, unitCents: 100, lastCounted: null, countFirst: true, ...o,
})

describe('sheetName', () => {
  it('numbered, short, no forbidden characters, unique', () => {
    const used = new Set<string>()
    expect(sheetName(0, 'Floral Supplies · best sellers 1', used)).toBe('01 Floral Supplies 1')
    expect(sheetName(1, 'Shelf check 1', used)).toBe('02 Shelf check 1')
    expect(sheetName(2, 'Toys / Novelties: [big] category with a very long name · best sellers 12', used)).toBe('03 Toys Novelties big category')
    expect(sheetName(2, 'Toys / Novelties: [big] category with a very long name · best sellers 12', used)).toBe('03 Toys Novelties big categ (2)')
    for (const n of used) expect(n.length).toBeLessThanOrEqual(31)
  })
})

describe('time estimates', () => {
  it('minutes per session at the measured pace, rounded up; none without a pace', () => {
    expect(sessionMinutes(50, 20)).toBe(17)
    expect(sessionMinutes(1, 5)).toBe(1)
    expect(sessionMinutes(50, null)).toBeNull()
  })
  it('hours until known stock reaches a goal; 0 if already there; null if never', () => {
    const plan = buildPlan([p('a', { ratePerDay: 8 }), p('b', { ratePerDay: 2, category: 'Pens' })], new Set(), now, 1)
    // a adds 80% (session 1), b the last 20%
    expect(hoursToCoverage(plan.sessions, 360, 0.8, plan.coverage)).toBe(0.1) // 1 product x 6 min
    expect(hoursToCoverage(plan.sessions, 3600, 1, plan.coverage)).toBe(2)
    expect(hoursToCoverage(plan.sessions, 3600, 0.5, 0.6)).toBe(0)
    expect(hoursToCoverage(plan.sessions, null, 0.8, 0)).toBeNull()
  })
})

describe('planXlsx', () => {
  const products = [p('a', { ratePerDay: 8 }), p('b', { ratePerDay: 2 }), p('z', { stock: 0, ratePerDay: 30, category: 'Plush' })]
  const plan = buildPlan(products, new Set(), now)
  const wb = XLSX.read(planXlsx({ ...plan, products: new Map(products.map((x) => [x.id, x])), paceSeconds: 20, day: '2026-12-22' }))
  const rows = (name: string) => XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, blankrows: false })

  it('an overview, then a sheet per session in plan order', () => {
    expect(wb.SheetNames).toEqual(['Overview', '01 Shelf check 1', '02 Floral Supplies'])
    const o = rows('Overview')
    expect(o[0]).toEqual(['Count plan', '2026-12-22'])
    expect(o[3]).toEqual(['#', 'Session', 'Sheet', 'Products', 'Adds', 'Known after', 'Minutes'])
    expect(o[4]).toEqual([1, 'Shelf check 1', '01 Shelf check 1', 1, '75%', '75%', 1])
    expect(o[5]).toEqual([2, 'Floral Supplies · best sellers', '02 Floral Supplies', 2, '25%', '100%', 1])
  })
  it('a session sheet: its products best first, with an empty Counted column', () => {
    const s = rows('02 Floral Supplies')
    expect(s[0]).toEqual(['Floral Supplies · best sellers', 'Count every piece; write the total.'])
    expect(s[1]).toEqual(['#', 'SKU', 'Name', 'Category', 'Erply shows', 'Sells per day', 'Counted'])
    expect(s.slice(2)).toEqual([[1, 'A', 'Item a', 'Floral Supplies', 1000, 8, ''], [2, 'B', 'Item b', 'Floral Supplies', 1000, 2, '']])
    expect(rows('01 Shelf check 1')[0][1]).toMatch(/write 0 if the shelf is empty/)
  })
})
