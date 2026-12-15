import { describe, expect, it } from 'vitest'
import { planBinAssignment, repadBinCode, rowsFromSheet } from '../lib/pick-bins'

// Product pick bins from the warehouse's SKU-to-bin sheet (lib/pick-bins.ts).

const BINS = [
  { id: 'b1', code: '1314-08-1', status: 'ACTIVE' },
  { id: 'b2', code: '0708-09-1', status: 'ACTIVE' },
  { id: 'b3', code: '0102-04-1', status: 'ARCHIVED' },
]
const PRODUCTS = [
  { id: 'p1', sku: 'F287853', pick_bin_id: null },
  { id: 'p2', sku: 'F286557', pick_bin_id: 'b1' },
  { id: 'p3', sku: 'F287829', pick_bin_id: 'b1' },
  { id: 'p4', sku: 'F111111', pick_bin_id: null },
]

describe('repadBinCode', () => {
  it('restores leading zeros on aisle-rack-level codes, leaves others as typed', () => {
    expect(repadBinCode('708-9-1')).toBe('0708-09-1')
    expect(repadBinCode(' 1314-08-1 ')).toBe('1314-08-1')
    expect(repadBinCode('dock a')).toBe('DOCK A')
  })
})

describe('planBinAssignment', () => {
  it('new, moved, unchanged, and every kind of problem, each reported', () => {
    const plan = planBinAssignment(
      [
        { sku: 'f287853', bin: '1314-08-1' }, // new (case-insensitive SKU)
        { sku: 'F286557', bin: '708-9-1' }, // moved b1 -> b2, Excel-stripped zeros
        { sku: 'F287829', bin: '1314-08-1' }, // already there
        { sku: 'F999999', bin: '1314-08-1' }, // no such product
        { sku: 'F111111', bin: '9999-99-9' }, // no such bin
        { sku: 'F111111', bin: '1314-08-1' }, // ...and listed twice with different bins
        { sku: '', bin: '1314-08-1' }, // blank
      ],
      PRODUCTS,
      BINS,
    )
    expect(plan.changes).toEqual([
      { productId: 'p1', sku: 'F287853', from: null, to: '1314-08-1', toBinId: 'b1' },
      { productId: 'p2', sku: 'F286557', from: '1314-08-1', to: '0708-09-1', toBinId: 'b2' },
    ])
    expect(plan.unchanged).toBe(1)
    expect(plan.unknownSkus).toEqual(['F999999'])
    expect(plan.conflicts).toEqual([{ sku: 'F111111', bins: ['9999-99-9', '1314-08-1'] }])
    expect(plan.blank).toBe(1)
    expect(plan.repadded).toBe(1)
  })

  it('an unknown or archived bin is reported, not assigned', () => {
    const plan = planBinAssignment([{ sku: 'F287853', bin: 'NOPE' }, { sku: 'F111111', bin: '0102-04-1' }], PRODUCTS, BINS)
    expect(plan.changes).toEqual([])
    expect(plan.unknownBins).toEqual([{ sku: 'F287853', bin: 'NOPE' }])
    expect(plan.archivedBins).toEqual([{ sku: 'F111111', bin: '0102-04-1' }])
  })

  it('the same SKU twice with the same bin is fine', () => {
    expect(planBinAssignment([{ sku: 'F287853', bin: '1314-08-1' }, { sku: 'F287853', bin: '1314-08-1' }], PRODUCTS, BINS).changes).toHaveLength(1)
  })
})

describe('rowsFromSheet', () => {
  it('finds the SKU and Bin columns under common names', () => {
    expect(rowsFromSheet([{ 'Item #': 'F1', Location: '1314-08-1', Qty: 3 }])).toEqual({ rows: [{ sku: 'F1', bin: '1314-08-1' }] })
    expect(rowsFromSheet([{ SKU: ' F2 ', 'Bin Code': ' 0708-09-1 ' }])).toEqual({ rows: [{ sku: 'F2', bin: '0708-09-1' }] })
  })

  it('says which columns it found when it can\'t tell', () => {
    expect(rowsFromSheet([{ Name: 'x', Where: 'y' }])).toEqual({ error: 'Couldn\'t find the columns: the sheet needs a "SKU" column and a "Bin" column (found: Name, Where).' })
    expect(rowsFromSheet([])).toHaveProperty('error')
  })
})
