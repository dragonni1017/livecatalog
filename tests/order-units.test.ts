import { describe, expect, it } from 'vitest'
import { defaultUnit, formatQty, mergeUnits, piecesPer, resolveOrderUnit, unitLabel, unitSizes, unitsOffered } from '@/lib/order-units'

// Name shapes taken from the 2,401 visible products (2026-12-04 survey).
describe('unitSizes', () => {
  it('reads pack and case from a consistent spec', () => {
    expect(unitSizes('Glitter Bottle - 12/pk 10bx/cs cs.120')).toEqual({ pack: 12, case: 120 })
    expect(unitSizes('Ribbon - 6/pk 6bx/cs cs.36')).toEqual({ pack: 6, case: 36 })
  })
  it('1 per pack: no Pack, Case still offered', () => {
    expect(unitSizes('Snakes 30cm - 1/pk 216bx/cs cs.216')).toEqual({ pack: null, case: 216 })
  })
  it('one pack per case: Pack only (a case would be the same thing)', () => {
    expect(unitSizes('Balloons - 240/pk 1bx/cs cs.240')).toEqual({ pack: 240, case: null })
  })
  it('1/pk 1bx/cs with no cs.N: piece only', () => {
    expect(unitSizes('Lamp - 1/pk 1bx/cs')).toEqual({ pack: null, case: null })
  })
  it('no cs.N: case = per-pack x boxes', () => {
    expect(unitSizes('Hats - 12/pk 4bx/cs')).toEqual({ pack: 12, case: 48 })
  })
  it('cs.N that counts boxes, not pieces: piece only (ambiguous)', () => {
    expect(unitSizes('Paper - 20/pk 50bx/cs cs.50')).toEqual({ pack: null, case: null })
    expect(unitSizes('Cards - 12/pk 45bx/cs cs.45pk')).toEqual({ pack: null, case: null })
    expect(unitSizes('Sets - 12/pk 30bx/cs cs.30set')).toEqual({ pack: null, case: null })
  })
  it('no pack spec: piece only', () => {
    for (const n of ['Plates - 240/cs', 'Thing', '', null, undefined, 'Broken - /pk bx/cs cs.']) expect(unitSizes(n)).toEqual({ pack: null, case: null })
  })
})

describe('units offered and default', () => {
  it('pc always, then what the product has; default Pack when there is one', () => {
    const full = unitSizes('A - 12/pk 10bx/cs cs.120')
    expect(unitsOffered(full)).toEqual(['pc', 'pack', 'case'])
    expect(defaultUnit(full)).toBe('pack')
    const caseOnly = unitSizes('B - 1/pk 24bx/cs cs.24')
    expect(unitsOffered(caseOnly)).toEqual(['pc', 'case'])
    expect(defaultUnit(caseOnly)).toBe('pc')
    expect(unitsOffered(unitSizes('C'))).toEqual(['pc'])
  })
  it('piecesPer', () => {
    const s = unitSizes('A - 12/pk 10bx/cs cs.120')
    expect([piecesPer('pc', s), piecesPer('pack', s), piecesPer('case', s), piecesPer(undefined, s)]).toEqual([1, 12, 120, 1])
    expect(piecesPer('case', unitSizes('C'))).toBe(1)
  })
})

describe('formatQty / unitLabel', () => {
  it('says what was ordered, with pieces', () => {
    expect(formatQty(5)).toBe('5 pcs')
    expect(formatQty(1)).toBe('1 pc')
    expect(formatQty(12, 'pack', 12)).toBe('1 pack (12 pcs)')
    expect(formatQty(240, 'case', 120)).toBe('2 cases (240 pcs)')
    expect(formatQty(120, 'case', 120)).toBe('1 case (120 pcs)')
  })
  it('falls back to pieces when it does not divide or there is no size', () => {
    expect(formatQty(13, 'pack', 12)).toBe('13 pcs')
    expect(formatQty(12, 'pack', null)).toBe('12 pcs')
    expect(formatQty(12, 'pack', 1)).toBe('12 pcs')
  })
  it('unitLabel is null for plain pieces, so old displays are unchanged', () => {
    expect(unitLabel(4, null, null)).toBeNull()
    expect(unitLabel(4, 'pc', 1)).toBeNull()
    expect(unitLabel(13, 'pack', 12)).toBeNull()
    expect(unitLabel(24, 'pack', 12)).toBe('2 packs (24 pcs)')
  })
})

describe('mergeUnits', () => {
  it('adds pieces and keeps a unit the total divides by, newest first', () => {
    expect(mergeUnits({ qty: 120, unit: 'case', unitSize: 120 }, { qty: 12, unit: 'pack', unitSize: 12 })).toEqual({ qty: 132, unit: 'pack', unitSize: 12 })
    expect(mergeUnits({ qty: 12, unit: 'pack', unitSize: 12 }, { qty: 108, unit: 'pc', unitSize: 1 })).toEqual({ qty: 120, unit: 'pack', unitSize: 12 })
    expect(mergeUnits({ qty: 12, unit: 'pack', unitSize: 12 }, { qty: 5 })).toEqual({ qty: 17, unit: 'pc', unitSize: 1 })
    expect(mergeUnits({ qty: 3 }, { qty: 4 })).toEqual({ qty: 7, unit: 'pc', unitSize: 1 })
  })
})

describe('resolveOrderUnit (server)', () => {
  const name = 'A - 12/pk 10bx/cs cs.120'
  it('keeps a unit the product offers when the pieces divide by it', () => {
    expect(resolveOrderUnit(name, 'case', 240)).toEqual({ unit: 'case', size: 120 })
    expect(resolveOrderUnit(name, 'pack', 36)).toEqual({ unit: 'pack', size: 12 })
  })
  it('falls back to pieces for anything else', () => {
    expect(resolveOrderUnit(name, 'case', 100)).toEqual({ unit: 'pc', size: 1 })
    expect(resolveOrderUnit(name, 'pallet', 120)).toEqual({ unit: 'pc', size: 1 })
    expect(resolveOrderUnit('Paper - 20/pk 50bx/cs cs.50', 'case', 50)).toEqual({ unit: 'pc', size: 1 })
    expect(resolveOrderUnit(name, undefined, 7)).toEqual({ unit: 'pc', size: 1 })
  })
})
