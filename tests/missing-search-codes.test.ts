import { describe, expect, it } from 'vitest'
import { looksLikeCode, missingCodeDemand, type QbItem } from '../lib/missing-search-codes'

const ev = (term: string, created_at = '2026-12-20T10:00:00Z') => ({ term: `[no_results] ${term}`, created_at })
const qb = (o: Partial<QbItem>): QbItem => ({ full_name: 'X', sku: null, barcode: null, sales_desc: null, is_active: true, ...o })

describe('looksLikeCode', () => {
  it('one word with a digit, 5+ characters', () => {
    expect(['s162781', '737879106211', 'bear12'].map(looksLikeCode)).toEqual([true, true, true])
    expect(['christmas', 'p27', '3d glow'].map(looksLikeCode)).toEqual([false, false, false])
  })
})

describe('missingCodeDemand', () => {
  const catalog = new Set(['p257299', '737879100141'])
  const items = [qb({ full_name: 'S162781', sku: 'S162781', sales_desc: 'Squishy Cat' }), qb({ full_name: 'G333178', barcode: '737879098300', sales_desc: 'Gift Bag' })]
  it('QuickBooks items (by SKU, name or barcode) and L&Y barcodes no product has; most searched first', () => {
    const rows = missingCodeDemand([
      ev('S162781'), ev('s162781', '2026-12-22T10:00:00Z'),
      ev('737879098300'),          // a QuickBooks item's barcode
      ev('737879106211'),          // an L&Y barcode nobody has
      ev('p257299'),               // in the catalog (hidden): the other list's job
      ev('737879100141'),          // a catalog barcode
      ev('9344458452686'),         // someone else's barcode: unknown, left out
      ev('flp009mav'),             // unknown code: left out
      ev('christmas headband'),    // not a code
    ], catalog, items)
    expect(rows.map((r) => [r.code, r.kind, r.times, r.qb?.sales_desc ?? null])).toEqual([
      ['s162781', 'quickbooks', 2, 'Squishy Cat'],
      ['737879098300', 'quickbooks', 1, 'Gift Bag'],
      ['737879106211', 'ly_barcode', 1, null],
    ])
    expect(rows[0].lastSearched).toBe('2026-12-22T10:00:00Z')
  })
  it('a QuickBooks barcode for a product the catalog has under another barcode: reported as such, not "add it"', () => {
    const rows = missingCodeDemand([ev('737879098300')], catalog, items, new Map([['g333178', 'G333178']]))
    expect(rows).toEqual([expect.objectContaining({ code: '737879098300', kind: 'other_barcode', catalogSku: 'G333178' })])
  })
})
