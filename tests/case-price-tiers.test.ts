import { describe, expect, it } from 'vitest'
import {
  caseTierUnitCents,
  formatTierRule,
  retailFromCaseCents,
  roundCentsUpTo,
  tierApplies,
  tierUnitPriceCents,
} from '../lib/order-rules'
import { priceWithPromotion } from '../lib/promotions'
import { pickCustomerPricing } from '../lib/customer-pricing'

// The user's rules (2026-12-01): QuickBooks price = case price. Tiers are
// case x1.1 / x1.2 / x1.5 rounded UP to the nickel; retail is case x2 rounded
// UP to the quarter, .75 allowed.
const DIST = { discountPct: 54, caseMultiplier: 1.1 }
const WHOLESALE = { discountPct: 50, caseMultiplier: 1.2 }
const EXCLUSIVE = { discountPct: 38, caseMultiplier: 1.5 }

describe('rounding up', () => {
  it('to the nickel and the quarter, never down', () => {
    expect(roundCentsUpTo(201, 5)).toBe(205)
    expect(roundCentsUpTo(205, 5)).toBe(205)
    expect(roundCentsUpTo(2000.4, 5)).toBe(2005)
    expect(roundCentsUpTo(360, 25)).toBe(375) // .75 allowed
    expect(roundCentsUpTo(444, 25)).toBe(450)
  })
  it('float noise does not push a clean price up a step', () => {
    expect(caseTierUnitCents(100, 1.1)).toBe(110) // 100 x 1.1 = 110.00000000000001
    expect(caseTierUnitCents(300, 1.1)).toBe(330)
    expect(caseTierUnitCents(1000, 1.2)).toBe(1200)
  })
})

describe('the price table', () => {
  // [case, distributor/chain, wholesale, exclusive, retail]
  const table: [number, number, number, number, number][] = [
    [100, 110, 120, 150, 200],
    [185, 205, 225, 280, 375],
    [300, 330, 360, 450, 600],
    [500, 550, 600, 750, 1000],
    [1000, 1100, 1200, 1500, 2000],
    [1700, 1870, 2040, 2550, 3400],
  ]
  for (const [c, dist, whole, excl, retail] of table) {
    it(`case $${(c / 100).toFixed(2)}`, () => {
      expect(caseTierUnitCents(c, 1.1)).toBe(dist)
      expect(caseTierUnitCents(c, 1.2)).toBe(whole)
      expect(caseTierUnitCents(c, 1.5)).toBe(excl)
      expect(retailFromCaseCents(c)).toBe(retail)
      expect(tierUnitPriceCents(retail, c, DIST)).toBe(dist)
      expect(tierUnitPriceCents(retail, c, WHOLESALE)).toBe(whole)
      expect(tierUnitPriceCents(retail, c, EXCLUSIVE)).toBe(excl)
    })
  }
})

describe('tierUnitPriceCents', () => {
  it('no case price: the old percent off retail, unchanged', () => {
    expect(tierUnitPriceCents(1200, null, WHOLESALE)).toBe(600)
    expect(tierUnitPriceCents(1200, undefined, EXCLUSIVE)).toBe(750) // 744 to the nearest quarter, as before
  })
  it('a tier without a multiplier (or no tier) never uses the case price', () => {
    expect(tierUnitPriceCents(1200, 500, { discountPct: 50 })).toBe(600)
    expect(tierUnitPriceCents(1200, 500, { discountPct: 0, caseMultiplier: null })).toBe(1200)
  })
  it('never above the retail price it is given', () => {
    expect(tierUnitPriceCents(500, 1000, EXCLUSIVE)).toBe(500)
  })
  it('tierApplies (for the struck-through price)', () => {
    expect(tierApplies(WHOLESALE, 500)).toBe(true)
    expect(tierApplies({ discountPct: 0, caseMultiplier: 1.2 }, null)).toBe(false)
    expect(tierApplies({ discountPct: 0, caseMultiplier: null }, 500)).toBe(false)
  })
  it('labels', () => {
    expect(formatTierRule(WHOLESALE)).toBe('case +20%')
    expect(formatTierRule(DIST)).toBe('case +10%')
    expect(formatTierRule(EXCLUSIVE)).toBe('case +50%')
    expect(formatTierRule({ discountPct: 50 })).toBe('50% off')
  })
})

describe('order lines (priceWithPromotion) price per unit from the case price', () => {
  const line = (id: string, unit: number, qty: number, casePrice: number | null, overridden = false) => ({
    product_id: id, base_total_cents: unit * qty, unit_price_cents: unit, qty, case_price_cents: casePrice, overridden,
  })
  it('unit price x qty, nothing rounded on the total; the cart shows the same unit price', () => {
    const r = priceWithPromotion([line('a', 375, 7, 185), line('b', 1200, 3, null)], { tierPct: 50, caseMultiplier: 1.2 })
    expect(r.totals).toEqual([225 * 7, 1800]) // a: case 1.85 x1.2 = 2.25; b: no case price -> 50% off the total
    expect(r.totals[0]).toBe(tierUnitPriceCents(375, 185, WHOLESALE) * 7)
  })
  it("a rep's hand price is left alone", () => {
    expect(priceWithPromotion([line('a', 999, 2, 185, true)], { tierPct: 50, caseMultiplier: 1.2 }).totals).toEqual([1998])
  })
  it('a promo code still takes the better of the two, never stacked', () => {
    const lines = [line('a', 1000, 1, 500)] // wholesale = $6.00
    expect(priceWithPromotion(lines, { tierPct: 50, caseMultiplier: 1.2, promo: { code: 'BIG', percent_off: 60, min_subtotal_cents: null } }).totals).toEqual([400])
    expect(priceWithPromotion(lines, { tierPct: 50, caseMultiplier: 1.2, promo: { code: 'SMALL', percent_off: 10, min_subtotal_cents: null } }).totals).toEqual([600])
  })
  it('no tier: retail', () => {
    expect(priceWithPromotion([line('a', 1000, 2, 500)], { tierPct: 0, caseMultiplier: null }).totals).toEqual([2000])
  })
})

describe('a customer tier carries its multiplier', () => {
  it('from price_tiers.case_multiplier (a numeric string from PostgREST)', () => {
    const tier = { code: 'wholesale', label: 'Wholesale', discount_percent: '50', case_multiplier: '1.2', active: true }
    expect(pickCustomerPricing({ discount_percent: 0, price_tier_code: 'wholesale' }, tier).caseMultiplier).toBe(1.2)
    expect(pickCustomerPricing({ discount_percent: 10, price_tier_code: null }, null).caseMultiplier).toBeNull()
  })
})

describe("Erply's product price is the case price (2026-12-02)", async () => {
  const { erplyPrices } = await import('../lib/erply')
  it('the sync reads it as the case price and shows retail = case x2 up to the quarter', () => {
    expect(erplyPrices(10)).toEqual({ price: 20, caseCents: 1000 })
    expect(erplyPrices(4.1)).toEqual({ price: 8.25, caseCents: 410 })
    expect(erplyPrices(1.85)).toEqual({ price: 3.75, caseCents: 185 })
  })
  it('no Erply price: $0 and no case price', () => {
    expect(erplyPrices(0)).toEqual({ price: 0, caseCents: null })
  })
})
