import { describe, expect, it } from 'vitest'
import { diffQbItems, parseChangeBody, pricesFromCase, shouldAutoRequestItemPull, type StoredQbItem } from '../lib/qb-changes'

const stored = (id: string, o: Partial<StoredQbItem> = {}): StoredQbItem => ({ qb_item_list_id: id, sku: id, sales_desc: 'Red Bow', sales_price: '4.10', is_active: true, ...o })

describe('diffQbItems', () => {
  it('a price change, with the case price in cents', () => {
    expect(diffQbItems([stored('A')], [{ listId: 'A', sku: 'A', salesDesc: 'Red Bow', salesPrice: 4.5, isActive: true }], false)).toEqual([
      { qb_item_list_id: 'A', sku: 'A', kind: 'price', old_value: '4.10', new_value: '4.50', old_case_cents: 410, new_case_cents: 450 },
    ])
  })
  it('nothing when nothing changed (numeric strings, spacing)', () => {
    expect(diffQbItems([stored('A', { sales_desc: ' Red  Bow ' })], [{ listId: 'A', sku: 'A', salesDesc: 'Red Bow', salesPrice: 4.1, isActive: true }], false)).toEqual([])
  })
  it('description, inactive and new items', () => {
    const out = diffQbItems(
      [stored('A'), stored('B')],
      [
        { listId: 'A', sku: 'A', salesDesc: 'Blue Bow', salesPrice: 4.1, isActive: true },
        { listId: 'B', sku: 'B', salesDesc: 'Red Bow', salesPrice: 4.1, isActive: false },
        { listId: 'C', sku: 'C', salesDesc: 'New Thing', salesPrice: 2, isActive: true },
        { listId: 'D', sku: 'D', salesDesc: 'Old Thing', salesPrice: 2, isActive: false },
      ],
      false,
    )
    expect(out.map((c) => `${c.sku}:${c.kind}`)).toEqual(['A:description', 'B:inactive', 'C:new_item'])
    expect(out[2].new_case_cents).toBe(200)
  })
  it('a price removed in QuickBooks, or a blank description, is not a change to act on', () => {
    expect(diffQbItems([stored('A')], [{ listId: 'A', sku: 'A', salesDesc: '', isActive: true }], false)).toEqual([])
  })
  it('the very first pull (empty directory) flags no new items', () => {
    expect(diffQbItems([], [{ listId: 'C', sku: 'C', salesPrice: 2, isActive: true }], true)).toEqual([])
  })
  it('a repeated list id in one page counts once', () => {
    const p = { listId: 'A', sku: 'A', salesDesc: 'Red Bow', salesPrice: 5, isActive: true }
    expect(diffQbItems([stored('A')], [p, p], false)).toHaveLength(1)
  })
})

describe('pricesFromCase', () => {
  it('retail x2 up to the quarter, tiers up to the nickel', () => {
    expect(pricesFromCase(410, { wholesale: 1.2, distribution_chain: 1.1, exclusive: 1.5 })).toEqual({
      retail: 825, tiers: { wholesale: 495, distribution_chain: 455, exclusive: 615 },
    })
  })
})

describe('shouldAutoRequestItemPull', () => {
  const now = new Date('2026-12-02T18:00:00Z')
  it('once a day', () => {
    expect(shouldAutoRequestItemPull({ status: 'done', requested_at: '2026-12-01T16:00:00Z', completed_at: '2026-12-01T16:50:00Z' }, now)).toBe(true)
    expect(shouldAutoRequestItemPull({ status: 'done', requested_at: '2026-12-02T08:00:00Z', completed_at: '2026-12-02T08:10:00Z' }, now)).toBe(false)
  })
  it('never while one is requested or running, and not without a state row', () => {
    expect(shouldAutoRequestItemPull({ status: 'in_progress', requested_at: '2026-11-01T00:00:00Z', completed_at: null }, now)).toBe(false)
    expect(shouldAutoRequestItemPull({ status: 'requested', requested_at: '2026-11-01T00:00:00Z', completed_at: null }, now)).toBe(false)
    expect(shouldAutoRequestItemPull(null, now)).toBe(false)
  })
  it('retries a day after an error', () => {
    expect(shouldAutoRequestItemPull({ status: 'error', requested_at: '2026-12-01T10:00:00Z', completed_at: null }, now)).toBe(true)
  })
})

describe('parseChangeBody', () => {
  const id = '0b7c6f5e-1d2a-4c3b-9e8f-7a6b5c4d3e2f'
  it('accepts the four actions; flag needs a note', () => {
    expect(parseChangeBody({ id, action: 'approve' })).toEqual({ id, action: 'approve', note: '' })
    expect(parseChangeBody({ id, action: 'flag' })).toEqual({ error: 'Add a note to flag it.' })
    expect(parseChangeBody({ id, action: 'flag', note: ' check pack size ' })).toEqual({ id, action: 'flag', note: 'check pack size' })
    expect(parseChangeBody({ id, action: 'delete' })).toEqual({ error: 'Unknown action.' })
    expect(parseChangeBody({ id: 'x', action: 'skip' })).toEqual({ error: 'Missing or bad id.' })
  })
})
