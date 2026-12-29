import { describe, expect, it } from 'vitest'
import { isPlaceholderQty, shownQty } from '../lib/stock-display'

describe('shownQty (what quantity a customer sees)', () => {
  it('a real quantity shows; placeholders 1000 and 999, zero, negative and blank show none', () => {
    expect([12, 1001, 998, 5].map(shownQty)).toEqual([12, 1001, 998, 5])
    expect([1000, 999, 0, -3, null, undefined].map(shownQty)).toEqual([null, null, null, null, null, null])
  })
  it('isPlaceholderQty: only 1000 and 999', () => {
    expect([1000, 999, 0, 12, null].map(isPlaceholderQty)).toEqual([true, true, false, false, false])
  })
})
