import { describe, expect, it } from 'vitest'
import { isReturnPhotoPath, remainingQty, returnTotalCents, returnWindow, validateReturnRequest } from '@/lib/returns'

const DAY = 24 * 60 * 60 * 1000
const converted = (daysAgo: number) => ({ status: 'converted', status_changed_at: new Date(Date.UTC(2026, 11, 4) - daysAgo * DAY).toISOString(), created_at: '2026-01-01T00:00:00Z' })
const NOW = Date.UTC(2026, 11, 4)

describe('returnWindow', () => {
  it('is open for 30 days after the order is converted', () => {
    expect(returnWindow(converted(0), NOW).open).toBe(true)
    expect(returnWindow(converted(30), NOW).open).toBe(true)
    const late = returnWindow(converted(31), NOW)
    expect(late.open).toBe(false)
    expect(!late.open && late.why).toBe('expired')
  })
  it('is closed for orders that are not converted', () => {
    for (const status of ['new', 'contacted', 'lost']) {
      const w = returnWindow({ status, status_changed_at: new Date(NOW).toISOString(), created_at: new Date(NOW).toISOString() }, NOW)
      expect(!w.open && w.why).toBe('not_converted')
    }
  })
  it('falls back to created_at when status_changed_at is missing', () => {
    expect(returnWindow({ status: 'converted', status_changed_at: null, created_at: new Date(NOW - 5 * DAY).toISOString() }, NOW).open).toBe(true)
  })
})

const ORDER = 'b3a1c2d4-0000-4000-8000-000000000001'
const items = [
  { id: 'i1', sku: 'ABC-1', name: 'Bubble Wand', unit_price_cents: 1200, qty: 4 },
  { id: 'i2', sku: 'HAT-2', name: 'Party Hats', unit_price_cents: 800, qty: 2 },
]

describe('remainingQty', () => {
  it('subtracts open and approved requests, not declined ones', () => {
    const left = remainingQty(items, [
      { status: 'requested', items: [{ order_item_id: 'i1', qty: 1 }] },
      { status: 'approved', items: [{ order_item_id: 'i1', qty: 2 }] },
      { status: 'declined', items: [{ order_item_id: 'i2', qty: 2 }] },
    ])
    expect(left.get('i1')).toBe(1)
    expect(left.get('i2')).toBe(2)
  })
  it('never goes below zero', () => {
    expect(remainingQty(items, [{ status: 'approved', items: [{ order_item_id: 'i2', qty: 9 }] }]).get('i2')).toBe(0)
  })
})

describe('validateReturnRequest', () => {
  const ctx = { orderId: ORDER, orderItems: items, remaining: new Map([['i1', 4], ['i2', 1]]) }
  const photo = `${ORDER}/0f8fad5b-d9cb-469f-a165-70867728950e.jpg`

  it('accepts a good request and takes names and prices from the order, not the client', () => {
    const r = validateReturnRequest({ reason: 'damaged', details: ' crushed ', lines: [{ order_item_id: 'i1', qty: 2, name: 'HACKED', unit_price_cents: 1 }], photos: [photo] }, ctx)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.details).toBe('crushed')
    expect(r.value.lines).toEqual([{ order_item_id: 'i1', sku: 'ABC-1', name: 'Bubble Wand', unit_price_cents: 1200, qty: 2 }])
    expect(r.value.photoPaths).toEqual([photo])
    expect(returnTotalCents(r.value.lines)).toBe(2400)
  })

  it('rejects bad input with a readable message', () => {
    const bad = (body: Record<string, unknown>) => { const r = validateReturnRequest(body, ctx); return r.ok ? null : r.error }
    expect(bad({ reason: 'nope', lines: [{ order_item_id: 'i1', qty: 1 }] })).toMatch(/reason/)
    expect(bad({ reason: 'other', lines: [{ order_item_id: 'i1', qty: 1 }] })).toMatch(/details/)
    expect(bad({ reason: 'damaged', lines: [] })).toMatch(/at least one/)
    expect(bad({ reason: 'damaged', lines: [{ order_item_id: 'zzz', qty: 1 }] })).toMatch(/not on this order/)
    expect(bad({ reason: 'damaged', lines: [{ order_item_id: 'i1', qty: 1 }, { order_item_id: 'i1', qty: 1 }] })).toMatch(/not on this order/)
    expect(bad({ reason: 'damaged', lines: [{ order_item_id: 'i1', qty: 1.5 }] })).toMatch(/whole number/)
    expect(bad({ reason: 'damaged', lines: [{ order_item_id: 'i2', qty: 2 }] })).toMatch(/at most 1/)
    expect(bad({ reason: 'damaged', lines: [{ order_item_id: 'i1', qty: 1 }], photos: ['other-order/0f8fad5b-d9cb-469f-a165-70867728950e.jpg'] })).toMatch(/photo/)
    expect(bad({ reason: 'damaged', lines: [{ order_item_id: 'i1', qty: 1 }], photos: [photo, photo, photo, photo, photo] })).toMatch(/at most 4/)
    expect(bad({ reason: 'damaged', details: 'x'.repeat(2001), lines: [{ order_item_id: 'i1', qty: 1 }] })).toMatch(/2000/)
  })

  it('says so when every unit already has a request', () => {
    const r = validateReturnRequest({ reason: 'damaged', lines: [{ order_item_id: 'i2', qty: 1 }] }, { ...ctx, remaining: new Map([['i2', 0]]) })
    expect(!r.ok && r.error).toMatch(/already has a return request/)
  })
})

describe('isReturnPhotoPath', () => {
  it('only allows <order id>/<uuid>.<image ext>', () => {
    expect(isReturnPhotoPath(ORDER, `${ORDER}/0f8fad5b-d9cb-469f-a165-70867728950e.png`)).toBe(true)
    expect(isReturnPhotoPath(ORDER, `${ORDER}/../x/0f8fad5b-d9cb-469f-a165-70867728950e.png`)).toBe(false)
    expect(isReturnPhotoPath(ORDER, `${ORDER}/0f8fad5b-d9cb-469f-a165-70867728950e.pdf`)).toBe(false)
    expect(isReturnPhotoPath(ORDER, 'b3a1c2d4-0000-4000-8000-000000000002/0f8fad5b-d9cb-469f-a165-70867728950e.png')).toBe(false)
  })
})
