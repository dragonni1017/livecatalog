import { describe, expect, it } from 'vitest'
import {
  allocateReceipt, casesToPieces, leadTimeDays, medianDays, nextPoRef, onOrderBySku, orderStatus, remainingPieces, type OpenLine,
} from '../lib/purchase-orders'

const line = (over: Partial<OpenLine> = {}): OpenLine => ({
  lineId: 'l1', sku: 'ABC', status: 'sent', sentAt: '2026-10-01T00:00:00Z', expectedAt: '2026-12-01',
  pieces: 1200, receivedPieces: 0, closedShort: false, ...over,
})

describe('remainingPieces / casesToPieces', () => {
  it('ordered minus received; nothing once closed short or over-received', () => {
    expect(remainingPieces(line({ receivedPieces: 200 }))).toBe(1000)
    expect(remainingPieces(line({ receivedPieces: 200, closedShort: true }))).toBe(0)
    expect(remainingPieces(line({ receivedPieces: 1500 }))).toBe(0)
  })
  it('cases x case size; unknown case size means the number is pieces', () => {
    expect(casesToPieces(10, 120)).toBe(1200)
    expect(casesToPieces(10, null)).toBe(10)
    expect(casesToPieces(-3, 120)).toBe(0)
  })
})

describe('orderStatus', () => {
  it('draft and cancelled are set by a person and stay', () => {
    expect(orderStatus('draft', [line({ receivedPieces: 1200 })])).toBe('draft')
    expect(orderStatus('cancelled', [line()])).toBe('cancelled')
  })
  it('sent -> partly received -> received (closing the rest short counts as done)', () => {
    expect(orderStatus('sent', [line()])).toBe('sent')
    expect(orderStatus('sent', [line({ receivedPieces: 600 }), line()])).toBe('partly_received')
    expect(orderStatus('partly_received', [line({ receivedPieces: 1200 }), line({ receivedPieces: 300, closedShort: true })])).toBe('received')
    // Nothing ever arrived and every line closed short: cancelled, not received.
    expect(orderStatus('sent', [line({ closedShort: true }), line({ closedShort: true })])).toBe('cancelled')
  })
})

describe('onOrderBySku', () => {
  it('sums what is left on sent / partly received orders, earliest due date; drafts and cancelled do not count', () => {
    const m = onOrderBySku([
      line({ lineId: 'a', sku: 'abc ', receivedPieces: 200, expectedAt: '2027-02-01' }),
      line({ lineId: 'b', status: 'partly_received', expectedAt: '2027-01-15' }),
      line({ lineId: 'c', status: 'draft' }),
      line({ lineId: 'd', status: 'cancelled' }),
      line({ lineId: 'e', sku: 'XYZ', closedShort: true }),
    ])
    expect(m.get('ABC')).toEqual({ pieces: 2200, expectedAt: '2027-01-15' })
    expect(m.has('XYZ')).toBe(false)
  })
})

describe('allocateReceipt', () => {
  const older = line({ lineId: 'old', sentAt: '2026-09-01T00:00:00Z', pieces: 500 })
  const newer = line({ lineId: 'new', sentAt: '2026-10-01T00:00:00Z', pieces: 1000 })
  it('oldest order first, never past what a line still expects; leftovers are not allocated', () => {
    expect(allocateReceipt([{ shipmentLineId: 's1', sku: 'abc', pieces: 2000 }], [newer, older])).toEqual([
      { lineId: 'old', shipmentLineId: 's1', pieces: 500 },
      { lineId: 'new', shipmentLineId: 's1', pieces: 1000 },
    ])
  })
  it('an order arriving over two containers: the second fills the rest', () => {
    const first = allocateReceipt([{ shipmentLineId: 's1', sku: 'ABC', pieces: 300 }], [older])
    expect(first).toEqual([{ lineId: 'old', shipmentLineId: 's1', pieces: 300 }])
    const second = allocateReceipt([{ shipmentLineId: 's2', sku: 'ABC', pieces: 300 }], [{ ...older, receivedPieces: 300, status: 'partly_received' }])
    expect(second).toEqual([{ lineId: 'old', shipmentLineId: 's2', pieces: 200 }])
  })
  it('matching the same shipment line twice adds nothing; drafts, closed lines and other SKUs get nothing', () => {
    expect(allocateReceipt([{ shipmentLineId: 's1', sku: 'ABC', pieces: 100 }], [older], new Set(['s1']))).toEqual([])
    expect(allocateReceipt([{ shipmentLineId: 's1', sku: 'ABC', pieces: 100 }], [line({ status: 'draft' }), line({ lineId: 'x', closedShort: true })])).toEqual([])
    expect(allocateReceipt([{ shipmentLineId: 's1', sku: 'OTHER', pieces: 100 }], [older])).toEqual([])
  })
  it('a container never fills an order sent after it arrived', () => {
    const sentLater = line({ lineId: 'later', sentAt: '2026-11-15T00:00:00Z', pieces: 500 })
    const r = [{ shipmentLineId: 's1', sku: 'ABC', pieces: 400 }]
    expect(allocateReceipt(r, [sentLater], new Set(), '2026-11-01T00:00:00Z')).toEqual([])
    expect(allocateReceipt(r, [sentLater, older], new Set(), '2026-11-01T00:00:00Z')).toEqual([{ lineId: 'old', shipmentLineId: 's1', pieces: 400 }])
    expect(allocateReceipt(r, [sentLater], new Set(), '2026-11-20T00:00:00Z')).toEqual([{ lineId: 'later', shipmentLineId: 's1', pieces: 400 }])
  })
  it('two lines of one shipment share a line in turn', () => {
    expect(allocateReceipt([{ shipmentLineId: 's1', sku: 'ABC', pieces: 400 }, { shipmentLineId: 's2', sku: 'ABC', pieces: 400 }], [older])).toEqual([
      { lineId: 'old', shipmentLineId: 's1', pieces: 400 },
      { lineId: 'old', shipmentLineId: 's2', pieces: 100 },
    ])
  })
})

describe('lead time', () => {
  it('days from sent to received; median', () => {
    expect(leadTimeDays('2026-10-01T00:00:00Z', '2026-11-30T00:00:00Z')).toBe(60)
    expect(leadTimeDays(null, '2026-11-30T00:00:00Z')).toBeNull()
    expect(leadTimeDays('2026-11-30T00:00:00Z', '2026-10-01T00:00:00Z')).toBeNull()
    expect(medianDays([70, 50, 60])).toBe(60)
    expect(medianDays([50, 61])).toBe(56)
    expect(medianDays([])).toBeNull()
  })
})

describe('nextPoRef', () => {
  it('next number for the year, ignoring other years and odd refs', () => {
    expect(nextPoRef([], 2026)).toBe('PO-2026-001')
    expect(nextPoRef(['PO-2026-001', 'PO-2026-009', 'PO-2025-040', 'misc'], 2026)).toBe('PO-2026-010')
    expect(nextPoRef(['PO-2026-999'], 2026)).toBe('PO-2026-1000')
  })
})
