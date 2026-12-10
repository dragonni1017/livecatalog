import { describe, expect, it } from 'vitest'
import { looseSku, skuMatchCsv, skuMatchReport, type LineIn, type ProductIn } from '../lib/sku-match'

// SKU match report (/admin/sku-match, lib/sku-match.ts).

const L = (cust: string, txn: string, date: string, sku: string | null, cents: number, name: string | null = null): LineIn => ({ customer_list_id: cust, txn_id: txn, txn_date: date, sku, item_full_name: name, amount_cents: cents })
const P = (id: string, sku: string, extra: Partial<ProductIn> = {}): ProductIn => ({ id, sku, name: `Item ${sku}`, is_active: true, manually_hidden: false, ...extra })

describe('looseSku', () => {
  it('ignores case, spaces, dashes and a unit ending', () => {
    expect([looseSku('f286573-pk'), looseSku('F286573 CS'), looseSku('F286573'), looseSku(' ab-12 ')]).toEqual(['F286573', 'F286573', 'F286573', 'AB12'])
    expect(looseSku('PK')).toBe('PK') // too short to strip
  })
})

describe('skuMatchReport', () => {
  const products = [P('p1', 'A1'), P('p2', 'B2', { manually_hidden: true }), P('p3', 'C3', { is_active: false }), P('p4', 'F286573'), P('p5', 'D4')]
  const lines = [
    L('c1', 't1', '2026-11-01', 'a1', 1000),               // matched, visible
    L('c1', 't1', '2026-11-01', 'B2', 500),                // matched, hidden
    L('c2', 't2', '2026-10-01', 'C3', 700),                // matched, inactive
    L('c1', 't3', '2026-09-01', 'NEW1', 300, 'Bows:NEW1'), // missing
    L('c2', 't4', '2026-12-01', 'NEW1', 200),              // missing, 2nd store
    L('c3', 't5', '2026-08-01', 'F286573-PK', 400),        // missing, but looks like F286573
    L('c3', 't5', '2026-08-01', null, 999),                // no SKU: not counted
  ]
  const r = skuMatchReport(lines, products)

  it('the share of invoiced dollars matched', () => {
    expect(r.totals).toMatchObject({ amountCents: 3100, matchedCents: 2200, missingSkus: 2, hiddenProducts: 2 })
    expect(r.totals.matchedShare).toBeCloseTo(2200 / 3100)
  })

  it('missing SKUs, most stores first, with a possible match when one product fits loosely', () => {
    expect(r.missing).toEqual([
      { sku: 'NEW1', fullName: 'Bows:NEW1', description: null, stores: 2, invoices: 2, amountCents: 500, lastSold: '2026-12-01', suggestion: null },
      { sku: 'F286573-PK', fullName: null, description: null, stores: 1, invoices: 1, amountCents: 400, lastSold: '2026-08-01', suggestion: { productId: 'p4', sku: 'F286573', name: 'Item F286573' } },
    ])
  })

  it('selling but hidden or inactive on the site', () => {
    // Same stores and invoices: the bigger invoiced amount first.
    expect(r.hidden.map((h) => [h.sku, h.visibility, h.amountCents])).toEqual([['C3', 'inactive', 700], ['B2', 'hidden', 500]])
  })

  it('no suggestion when the loose key fits two products', () => {
    const two = skuMatchReport([L('c', 't', '2026-01-01', 'X1-PK', 100)], [P('a', 'X1'), P('b', 'x-1')])
    expect(two.missing[0].suggestion).toBeNull()
  })

  it('a hidden duplicate SKU loses to the storefront product (not listed as hidden)', () => {
    const dup = skuMatchReport([L('c', 't', '2026-01-01', 'Z9', 100)], [P('h', 'Z9', { manually_hidden: true }), P('v', 'z9')])
    expect([dup.hidden, dup.totals.matchedCents]).toEqual([[], 100])
  })

  it('no lines: no share', () => {
    expect(skuMatchReport([], products).totals.matchedShare).toBeNull()
  })

  it('CSV per list, in dollars', () => {
    expect(skuMatchCsv(r, 'missing').split('\r\n')[1]).toBe('NEW1,Bows:NEW1,,2,2,5.00,2026-12-01,')
    expect(skuMatchCsv(r, 'suggestions').split('\r\n')[1]).toBe('F286573-PK,,F286573,Item F286573,1,1,4.00')
    expect(skuMatchCsv(r, 'hidden').split('\r\n')[0]).toBe('sku,name,on_site,stores,invoices,invoiced,last_sold')
  })
})
