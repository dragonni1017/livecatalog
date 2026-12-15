import { describe, expect, it } from 'vitest'
import { binCodeKey, planBinAssignment, rowsFromSheet } from '../lib/pick-bins'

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

describe('binCodeKey', () => {
  it('ignores leading zeros in number parts, for both live code shapes', () => {
    // 461 live bins look like "03-02-2", 55 like "0708-09-1" (2026-12-15).
    expect(binCodeKey('03-02-2')).toBe(binCodeKey('3-2-2'))
    expect(binCodeKey('0708-09-1')).toBe(binCodeKey('708-9-1'))
    expect(binCodeKey(' 1314-08-1 ')).toBe('1314-8-1')
    expect(binCodeKey('03-02-2')).not.toBe(binCodeKey('03-02-3'))
    expect(binCodeKey('receiving_area')).toBe('RECEIVING_AREA')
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

  it('the common 2-digit-aisle codes ("03-02-2") match without their zeros, and "1-1-2" = "01-01-2" is not a conflict', () => {
    const bins = [...BINS, { id: 'b4', code: '03-02-2', status: 'ACTIVE' }, { id: 'b5', code: '01-01-2', status: 'ACTIVE' }]
    const plan = planBinAssignment(
      [{ sku: 'F287853', bin: '3-2-2' }, { sku: 'F111111', bin: '1-1-2' }, { sku: 'F111111', bin: '01-01-2' }],
      PRODUCTS,
      bins,
    )
    expect(plan.changes.map((c) => `${c.sku}->${c.to}`)).toEqual(['F287853->03-02-2', 'F111111->01-01-2'])
    expect(plan.conflicts).toEqual([])
    expect(plan.repadded).toBe(2)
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
