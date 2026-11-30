import { describe, expect, it } from 'vitest'
import { checkDigitOk, fillBlocker, normalizeBarcode, parseFillPlan, type FillFacts } from '@/lib/barcode-fill'

const base: FillFacts = {
  sku: 'T1', barcode: '737879104682', catalogBarcode: null, erplyBarcode: null,
  catalogHolders: [], erplyHolder: null, duplicateInPlan: false,
}

describe('checkDigitOk', () => {
  it('checks UPC-A and EAN-13, leaves other lengths alone', () => {
    expect(checkDigitOk('737879104682')).toBe(true)
    expect(checkDigitOk('737979104682')).toBe(false) // the T642196 label typo
    expect(checkDigitOk('4006381333931')).toBe(true)
    expect(checkDigitOk('4006381333932')).toBe(false)
    expect(checkDigitOk('73787910121')).toBeNull() // 11 digits: legitimate on this account
    expect(checkDigitOk('12345678')).toBeNull()
  })
})

describe('fillBlocker', () => {
  it('allows a valid barcode on a product blank in both systems', () => {
    expect(fillBlocker(base)).toBeNull()
    expect(fillBlocker({ ...base, catalogBarcode: '', erplyBarcode: '' })).toBeNull()
  })
  it('never changes an existing barcode, in either system', () => {
    expect(fillBlocker({ ...base, catalogBarcode: '73787910121' })).toMatch(/never changed/)
    expect(fillBlocker({ ...base, erplyBarcode: '111' })).toMatch(/never changed/)
    expect(fillBlocker({ ...base, catalogBarcode: '737879104682', erplyBarcode: '737879104682' })).toBe('already set to this barcode')
  })
  it('refuses a missing product, a taken barcode, a plan duplicate and a bad check digit', () => {
    expect(fillBlocker({ ...base, catalogBarcode: undefined })).toBe('not in the catalog')
    expect(fillBlocker({ ...base, erplyBarcode: undefined })).toBe('not in Erply')
    expect(fillBlocker({ ...base, erplyHolder: 'X9' })).toMatch(/on X9 in Erply/)
    expect(fillBlocker({ ...base, catalogHolders: ['X8'] })).toMatch(/on X8 in the catalog/)
    expect(fillBlocker({ ...base, duplicateInPlan: true })).toMatch(/twice/)
    expect(fillBlocker({ ...base, barcode: '737979104682' })).toMatch(/check digit/)
    expect(fillBlocker({ ...base, barcode: '737979104682', allowBadCheckDigit: true })).toBeNull()
    expect(fillBlocker({ ...base, barcode: '' })).toBe('no barcode given')
  })
})

describe('parseFillPlan / normalizeBarcode', () => {
  it('reads CSV or TSV, skips the header and comments, keeps the reason', () => {
    const text = 'sku,barcode,why\n# note\nT1,7378-7910-4682,label photo\nT2\t 737879104606 \tarrival list, row 2\n\n'
    expect(parseFillPlan(text)).toEqual([
      { sku: 'T1', barcode: '737879104682', why: 'label photo' },
      { sku: 'T2', barcode: '737879104606', why: 'arrival list, row 2' },
    ])
    expect(normalizeBarcode(null)).toBe('')
  })
})
