import { describe, expect, it } from 'vitest'
import { integrationProblems, isIntegrationProblem } from '@/lib/erply-readiness'

describe('isIntegrationProblem', () => {
  it('only a broken integration counts, not known data work', () => {
    for (const k of ['price_list_7', 'price_list_8', 'shown_not_in_erply', 'case_price_diff', 'duplicate_barcodes', 'negative_stock']) expect(isIntegrationProblem(k)).toBe(true)
    for (const k of ['unpriced', 'no_barcode', 'fake_stock', 'warehouse_2_empty', 'tiers_unpicked', 'held_price_diff']) expect(isIntegrationProblem(k)).toBe(false)
    expect(integrationProblems({ problems: [{ key: 'unpriced', text: 'a' }, { key: 'price_list_9', text: 'b' }] })).toEqual([{ key: 'price_list_9', text: 'b' }])
  })
})
