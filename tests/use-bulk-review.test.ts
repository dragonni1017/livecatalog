import { describe, expect, it } from 'vitest'
import { bulkSummary } from '@/components/admin/useBulkReview'

describe('bulkSummary', () => {
  it('says how many were done and lists the first five failures', () => {
    expect(bulkSummary('Renamed', 3, [])).toBe('Renamed: 3 of 3 done.')
    expect(bulkSummary('Approved', 10, ['A: refused', 'B: network error'])).toBe('Approved: 8 of 10 done. Not done: A: refused; B: network error')
    const many = Array.from({ length: 7 }, (_, i) => `S${i}: x`)
    expect(bulkSummary('Skipped', 7, many)).toBe('Skipped: 0 of 7 done. Not done: S0: x; S1: x; S2: x; S3: x; S4: x; and 2 more')
  })
})
