import { describe, expect, it } from 'vitest'
import { buildWaiting, type WaitingInputs } from '../lib/waiting-on-people'

const now = new Date('2026-12-29T19:00:00Z')
const none: WaitingInputs = { lastCountAppliedAt: '2026-12-20T10:00:00Z', oldRequests: { count: 0, oldestAt: null }, staleDrafts: [], lateOrders: [] }

describe('buildWaiting', () => {
  it('nothing waiting: no lines', () => {
    expect(buildWaiting(none, now)).toEqual([])
  })
  it('no stock count ever: a warehouse line aged from when counting went live (Dec 17)', () => {
    expect(buildWaiting({ ...none, lastCountAppliedAt: null }, now)).toEqual([
      expect.objectContaining({ id: 'first-count', who: 'Warehouse', href: '/admin/count/plan', age: '12 days' }),
    ])
  })
  it('old quote requests: how many, and the oldest age', () => {
    const [line] = buildWaiting({ ...none, oldRequests: { count: 28, oldestAt: '2026-06-25T18:00:00Z' } }, now)
    expect(line).toMatchObject({ who: 'Quotes', href: '/admin/orders?view=followup', age: 'oldest 187 days' })
    expect(line.title).toMatch(/^28 quote requests waiting over 30 days/)
  })
  it('purchase orders: drafts left sitting, and sent orders past their expected date', () => {
    const lines = buildWaiting({
      ...none,
      staleDrafts: [{ id: 'd1', ref: 'PO-2026-001', createdAt: '2026-12-24T18:00:00Z' }],
      lateOrders: [{ id: 'o1', ref: 'PO-2026-002', expectedAt: '2026-12-28' }],
    }, now)
    expect(lines.map((l) => [l.id, l.who, l.age])).toEqual([['draft-d1', 'Purchasing', '5 days'], ['late-o1', 'Purchasing', '1 day late']])
  })
})
