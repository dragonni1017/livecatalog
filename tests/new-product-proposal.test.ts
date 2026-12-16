import { describe, expect, it } from 'vitest'
import { neighbourCategory, proposedName, proposeNewProduct } from '../lib/new-product-proposal'

const qb = (salesDesc: string, fullName = '') => ({ salesDesc, fullName, salesPrice: 1.5 })

describe('proposeNewProduct: barcode sources', () => {
  const withQbBarcode = (barcode: string | null) => ({ ...qb('Furry Food Notebook - 16/pk - 48/cs'), barcode })

  it('typed or scanned first, then the container file, then QuickBooks', () => {
    expect(proposeNewProduct({ sku: 'P1', qb: withQbBarcode('012345678905'), givenBarcode: '111111111111', shipmentLine: { barcode: '222222222222' } as never, neighbours: [] }).barcode).toBe('111111111111')
    expect(proposeNewProduct({ sku: 'P1', qb: withQbBarcode('012345678905'), shipmentLine: { barcode: '222222222222' } as never, neighbours: [] }).barcode).toBe('222222222222')
    const p = proposeNewProduct({ sku: 'P1', qb: withQbBarcode('012345678905'), neighbours: [] })
    expect(p.barcode).toBe('012345678905') // leading zero kept
    expect(p.notes).toContain('Barcode from QuickBooks.')
  })

  it("a QuickBooks value that isn't 8-14 digits isn't used, and says so", () => {
    const p = proposeNewProduct({ sku: 'P1', qb: withQbBarcode('N/A'), neighbours: [] })
    expect(p.barcode).toBeNull()
    expect(p.notes.join(' ')).toContain('QuickBooks barcode "N/A" isn\'t 8-14 digits')
    expect(proposeNewProduct({ sku: 'P1', qb: withQbBarcode('0123-4567-8905'), neighbours: [] }).barcode).toBe('012345678905')
  })

  it('no QuickBooks barcode: as before', () => {
    const p = proposeNewProduct({ sku: 'P1', qb: withQbBarcode(null), neighbours: [] })
    expect(p.barcode).toBeNull()
    expect(p.notes).toContain('No barcode: scan or type one if the item has it.')
  })
})

describe('proposeNewProduct', () => {
  it('takes a stated pack spec from QuickBooks', () => {
    const p = proposeNewProduct({ sku: 'P257284', qb: qb('Furry Food Notebook - 16/pk - 48/cs'), neighbours: [] })
    expect([p.piecesPerPack, p.boxesPerCase]).toEqual([16, 3])
    expect(p.name).toBe('Furry Food Notebook - 16/pk 3bx/cs cs.48')
  })

  it('applies the plush rule to a bare N/cs plush', () => {
    const p = proposeNewProduct({ sku: 'P273772', qb: qb('Large Highland Cow Plush - 24/cs'), neighbours: [] })
    expect(p.name).toBe('Large Highland Cow Plush - 1/pk 24bx/cs cs.24')
    expect(p.notes.join(' ')).toMatch(/plush rule/)
  })

  it('copies a neighbour with the same case count, pack-sold for paper', () => {
    const p = proposeNewProduct({
      sku: 'F288257',
      qb: qb('Salmon Wrapping Paper - 60/cs'),
      neighbours: [
        { sku: 'F288255', name: 'Rose Wrapping Paper - 20/pk 60bx/cs cs.60', category: 'Papers' },
        { sku: 'F288256', name: 'Gold Wrapping Paper - 20/pk 60bx/cs cs.60', category: 'Papers' },
      ],
    })
    expect(p.name).toBe('Salmon Wrapping Paper - 20/pk 60bx/cs cs.60')
    expect(p.category).toBe('Papers')
    expect(p.notes.join(' ')).toMatch(/copied from F28825[56]/)
  })

  it('falls back to one-at-a-time with a carton from QuickBooks, flagged', () => {
    const p = proposeNewProduct({ sku: 'T642287', qb: qb('Spinner Ball - 216/cs 23X11X16 - 34 LBS'), neighbours: [] })
    expect(p.name).toBe('Spinner Ball - 1/pk 216bx/cs cs.216')
    expect([p.caseLengthIn, p.caseWidthIn, p.caseHeightIn, p.caseWeightLb]).toEqual([23, 11, 16, 34])
    expect(p.notes.join(' ')).toMatch(/assumed sold one at a time/)
  })

  it('leaves the pack size empty when nothing states a case count', () => {
    const p = proposeNewProduct({ sku: 'MK3213', qb: null, neighbours: [] })
    expect([p.piecesPerPack, p.boxesPerCase, p.name]).toEqual([null, null, null])
    expect(p.notes.join(' ')).toMatch(/Not in QuickBooks/)
  })

  it('prefers a typed barcode over the container line, and uses the line carton when QuickBooks has none', () => {
    const line = { barcode: '737879114414', piecesPerCase: 192, caseLengthIn: 20.5, caseWidthIn: 12.2, caseHeightIn: 15.8, caseWeightLb: 30.9 }
    const typed = proposeNewProduct({ sku: 'S162826', givenBarcode: '737879000001', qb: qb('Capybara Squishy'), shipmentLine: line, neighbours: [] })
    expect(typed.barcode).toBe('737879000001')
    expect(typed.caseLengthIn).toBe(20.5)
    const fromLine = proposeNewProduct({ sku: 'S162826', qb: qb('Capybara Squishy'), shipmentLine: line, neighbours: [] })
    expect(fromLine.barcode).toBe('737879114414')
    expect(fromLine.boxesPerCase).toBe(192)
  })
})

describe('neighbourCategory', () => {
  it('picks the most common category among nearby SKUs only', () => {
    expect(neighbourCategory('K229497', [
      { sku: 'K229494', name: 'x', category: 'Keychains' },
      { sku: 'K229498', name: 'x', category: 'Keychains' },
      { sku: 'K229510', name: 'x', category: 'Plush' },
      { sku: 'K229900', name: 'x', category: 'Plush' }, // too far away
    ])).toBe('Keychains')
    expect(neighbourCategory('K229497', [])).toBeNull()
  })
})

describe('proposedName', () => {
  it('builds piece- and pack-sold names, or null when incomplete', () => {
    expect(proposedName({ descriptor: 'Duck Keychain', piecesPerPack: 12, boxesPerCase: 20, soldBy: 'piece' })).toBe('Duck Keychain - 12/pk 20bx/cs cs.240')
    expect(proposedName({ descriptor: 'Red Paper', piecesPerPack: 20, boxesPerCase: 60, soldBy: 'pack' })).toBe('Red Paper - 20/pk 60bx/cs cs.60')
    expect(proposedName({ descriptor: 'Thing', piecesPerPack: null, boxesPerCase: 12, soldBy: 'piece' })).toBeNull()
  })
})
