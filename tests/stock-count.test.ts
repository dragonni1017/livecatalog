import { describe, expect, it } from 'vitest'
import { countChange, FAKE_TEST_STOCK, planApply, productsForCount, readBackOk, swingFlag, type CountLine } from '../lib/stock-count'

describe('countChange', () => {
  it('counted minus the Erply snapshot; null until both are known', () => {
    expect(countChange(1000, 12)).toBe(-988)
    expect(countChange(5, 9)).toBe(4)
    expect(countChange(null, 9)).toBeNull()
    expect(countChange(5, null)).toBeNull()
  })
})

describe('swingFlag', () => {
  it('the fake 1000 is flagged as such', () => {
    expect(swingFlag(FAKE_TEST_STOCK, 40)).toBe('fake_stock')
  })
  it('a big swing: over half AND at least 20 units', () => {
    expect(swingFlag(100, 30)).toBe('big_swing')   // -70
    expect(swingFlag(30, 5)).toBe('big_swing')     // -25, > 15
    expect(swingFlag(100, 85)).toBeNull()          // -15
    expect(swingFlag(10, 0)).toBeNull()            // -10: under 20 units
    expect(swingFlag(0, 48)).toBe('big_swing')     // found 48 where Erply had none
  })
  it('no change or not counted: no flag', () => {
    expect(swingFlag(50, 50)).toBeNull()
    expect(swingFlag(50, null)).toBeNull()
  })
})

describe('productsForCount', () => {
  const ps = [
    { id: 'a', pick_bin_id: 'bin1', category_id: 'cat-1' },
    { id: 'b', pick_bin_id: null, category_id: 'cat-1' },
    { id: 'c', pick_bin_id: 'bin2', category_id: 'cat-1' },
    { id: 'd', pick_bin_id: null, category_id: 'cat-2' },
  ]
  it('a bin: its assigned products', () => {
    expect(productsForCount(ps, { binId: 'bin1' }).map((p) => p.id)).toEqual(['a'])
  })
  it('a category: its products with no bin yet (binned ones are counted with their bin)', () => {
    expect(productsForCount(ps, { categoryId: 'cat-1' }).map((p) => p.id)).toEqual(['b'])
  })
  it('a planned session: exactly its products, binned or not', () => {
    expect(productsForCount(ps, { productIds: ['a', 'd', 'zz'], label: 'Shelf check 1' }).map((p) => p.id)).toEqual(['a', 'd'])
  })
})

describe('planApply', () => {
  const line = (id: string, o: Partial<CountLine>): CountLine => ({ id, product_id: `p${id}`, sku: `S${id}`, erply_product_id: 100 + Number(id), snapshot_qty: 10, counted_qty: 10, applied_at: null, ...o })
  it('adds, removes, leaves unchanged, and skips with a reason', () => {
    const plan = planApply([
      line('1', { snapshot_qty: 1000, counted_qty: 12 }),
      line('2', { snapshot_qty: 5, counted_qty: 9 }),
      line('3', {}),
      line('4', { applied_at: '2026-12-17T00:00:00Z' }),
      line('5', { counted_qty: null }),
      line('6', { snapshot_qty: null }),
      line('7', { erply_product_id: null }),
    ])
    expect(plan.remove).toEqual([{ lineId: '1', productId: 101, qty: 988 }])
    expect(plan.add).toEqual([{ lineId: '2', productId: 102, qty: 4 }])
    expect(plan.unchanged).toEqual(['3'])
    expect(plan.skipped.map((s) => [s.lineId, s.reason])).toEqual([
      ['4', 'already applied'], ['5', 'not counted'], ['6', 'no Erply stock read when opened'], ['7', 'not in Erply'],
    ])
  })
  it('an applied line is never sent again (an Erply delta twice is doubled)', () => {
    const plan = planApply([line('1', { snapshot_qty: 1000, counted_qty: 12, applied_at: 'x' })])
    expect(plan.add.length + plan.remove.length).toBe(0)
  })
})

describe('readBackOk', () => {
  it('Erply should read its pre-apply stock plus the change', () => {
    expect(readBackOk(1000, -988, 12)).toBe(true)
    expect(readBackOk(998, -988, 10)).toBe(true)   // 2 sold at the register mid-count: kept
    expect(readBackOk(1000, -988, 1000)).toBe(false)
  })
})

describe('swingFlag: placeholder snapshots', () => {
  it('999 is flagged like 1000; a real 0 is not a placeholder flag', () => {
    expect(swingFlag(999, 12)).toBe('fake_stock')
    expect(swingFlag(0, 5)).toBeNull()
  })
})
