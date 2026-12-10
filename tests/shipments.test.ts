import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { cleanShipments, newShipments, shipmentLine, trackingUrl, type Shipment } from '../lib/shipments'

// Shipment tracking on orders (migration 0116): packages recorded on a
// converted order, linked to the carrier on the buyer's page, emailed once.

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({
  orders: [] as Row[],
  emails: [] as Row[],
  events: [] as Row[],
  audits: [] as Row[],
  missingCols: false,
}))

vi.mock('../lib/order-emails', () => ({ notifyShipped: async (a: Row) => { st.emails.push({ packages: a.packages, first: a.first }) } }))
vi.mock('../lib/audit', () => ({ logAudit: async (e: Row) => { st.audits.push(e) } }))
vi.mock('../lib/webhooks', () => ({ emitOrderEventLater: (_db: unknown, event: string, id: string, extra: Row) => { st.events.push({ event, id, extra }) } }))
vi.mock('../lib/supabase', () => {
  const from = () => {
    let op = 'select'
    let payload: Row | null = null
    let cols = ''
    const filters: ((r: Row) => boolean)[] = []
    const run = () => {
      if (st.missingCols && (cols.includes('shipments') || (payload && 'shipments' in payload))) return { data: null, error: { code: '42703', message: 'no such column' } }
      const hit = st.orders.filter((r) => filters.every((f) => f(r)))
      if (op === 'update') hit.forEach((r) => Object.assign(r, payload))
      return { data: hit.map((r) => ({ ...r })), error: null }
    }
    const b: Record<string, unknown> = {
      select: (c: string) => { cols = c; return b },
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
      update: (p: Row) => { op = 'update'; payload = p; return b },
      maybeSingle: async () => { const r = run(); return { ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data } },
      then: (res: (v: unknown) => void) => res(run()),
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})

const TODAY = '2026-12-10'
const ups = (tracking = '1Z999AA10123456784', shipped_on = TODAY): Shipment => ({ carrier: 'ups', tracking, shipped_on })

describe('cleanShipments', () => {
  it('keeps valid packages, trims tracking, blanks optional tracking to null', () => {
    expect(cleanShipments([{ carrier: 'ups', tracking: ' 1Z999AA10123456784 ', shipped_on: TODAY }, { carrier: 'truck', tracking: '', shipped_on: '2026-12-09' }], TODAY)).toEqual({
      shipments: [ups(), { carrier: 'truck', tracking: null, shipped_on: '2026-12-09' }],
    })
  })

  it('rejects unknown carriers, missing tracking for parcel carriers, odd tracking, bad or far dates', () => {
    const err = (r: unknown) => ('error' in cleanShipments(r, TODAY) ? (cleanShipments(r, TODAY) as { error: string }).error : null)
    expect(err('x')).toMatch(/list/)
    expect(err([{ carrier: 'dhl', tracking: 'X1234', shipped_on: TODAY }])).toMatch(/carrier/)
    expect(err([{ carrier: 'fedex', tracking: '', shipped_on: TODAY }])).toMatch(/FedEx needs a tracking/)
    expect(err([{ carrier: 'ups', tracking: '<script>', shipped_on: TODAY }])).toMatch(/letters or digits/)
    expect(err([{ carrier: 'ups', tracking: '1Z9', shipped_on: TODAY }])).toMatch(/letters or digits/)
    expect(err([{ carrier: 'ups', tracking: '1Z999', shipped_on: '2026-02-30' }])).toMatch(/date/)
    expect(err([{ carrier: 'ups', tracking: '1Z999', shipped_on: '2026-12-12' }])).toMatch(/date/)
    expect(err([{ carrier: 'ups', tracking: '1Z999', shipped_on: '2025-11-01' }])).toMatch(/date/)
    expect(err(Array.from({ length: 21 }, () => ({ carrier: 'truck', shipped_on: TODAY })))).toMatch(/At most/)
    expect(cleanShipments([{ carrier: 'ups', tracking: '1Z999', shipped_on: '2026-12-11' }], TODAY)).not.toHaveProperty('error')
  })
})

describe('tracking links and email lines', () => {
  it('links the three parcel carriers, encoded, spaces dropped; none for truck / pickup / other', () => {
    expect(trackingUrl(ups('1Z 999'))).toBe('https://www.ups.com/track?tracknum=1Z999')
    expect(trackingUrl({ carrier: 'fedex', tracking: '1234-5678' })).toBe('https://www.fedex.com/fedextrack/?trknbr=1234-5678')
    expect(trackingUrl({ carrier: 'usps', tracking: '9400' })).toBe('https://tools.usps.com/go/TrackConfirmAction?tLabels=9400')
    expect(trackingUrl({ carrier: 'truck', tracking: 'T1' })).toBeNull()
    expect(trackingUrl({ carrier: 'ups', tracking: null })).toBeNull()
  })

  it('email line', () => {
    expect(shipmentLine(ups('1Z1234'))).toBe('- UPS 1Z1234 (Dec 10): https://www.ups.com/track?tracknum=1Z1234')
    expect(shipmentLine({ carrier: 'truck', tracking: null, shipped_on: TODAY })).toBe('- Our truck (Dec 10)')
  })

  it('newShipments: only packages not saved before', () => {
    expect(newShipments([ups('A1234')], [ups('A1234'), ups('B1234')])).toEqual([ups('B1234')])
    expect(newShipments([ups('A1234')], [])).toEqual([])
  })
})

describe('PUT /admin/api/orders/shipments', () => {
  const put = async (body: unknown) => {
    const { PUT } = await import('../app/admin/api/orders/shipments/route')
    const res = await PUT(new NextRequest('http://x/admin/api/orders/shipments', { method: 'PUT', body: JSON.stringify(body) }))
    return { status: res.status, body: await res.json() }
  }
  beforeEach(() => {
    // The route checks ship dates against today.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-10T18:00:00Z'))
    st.orders = [
      { id: 'o1', status: 'converted', shipments: [], shipped_at: null },
      { id: 'o2', status: 'contacted', shipments: [], shipped_at: null },
    ]
    st.emails = []
    st.events = []
    st.audits = []
    st.missingCols = false
  })

  it('first package: saves, sets shipped_at, emails "first", fires order.shipped, audits', async () => {
    const r = await put({ id: 'o1', shipments: [ups()] })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, added: 1, emailed: true })
    expect(st.orders[0].shipments).toEqual([ups()])
    expect(st.orders[0].shipped_at).toBeTruthy()
    expect(st.emails).toEqual([{ packages: [ups()], first: true }])
    expect(st.events).toEqual([{ event: 'order.shipped', id: 'o1', extra: { shipments: [ups()] } }])
    expect(st.audits[0]).toMatchObject({ action: 'order_shipments', entity_id: 'o1' })
  })

  it('a later package emails only the new one; re-saving the same packages emails nobody', async () => {
    await put({ id: 'o1', shipments: [ups('A1234')] })
    const firstAt = st.orders[0].shipped_at
    await put({ id: 'o1', shipments: [ups('A1234'), ups('B1234')] })
    expect(st.emails[1]).toEqual({ packages: [ups('B1234')], first: false })
    expect(st.orders[0].shipped_at).toBe(firstAt)
    await put({ id: 'o1', shipments: [ups('A1234'), ups('B1234')] })
    expect(st.emails).toHaveLength(2)
    expect(st.events).toHaveLength(2)
  })

  it('notify:false skips the email but still fires the webhook; removing every package clears shipped_at', async () => {
    const r = await put({ id: 'o1', shipments: [ups()], notify: false })
    expect(r.body.emailed).toBe(false)
    expect(st.emails).toEqual([])
    expect(st.events).toHaveLength(1)
    expect(String(st.audits[0].new_value)).toContain('no customer email')
    await put({ id: 'o1', shipments: [] })
    expect(st.orders[0].shipped_at).toBeNull()
  })

  it('refuses orders not converted, unknown orders, bad input, and before migration 0116', async () => {
    expect((await put({ id: 'o2', shipments: [ups()] })).status).toBe(409)
    expect((await put({ id: 'nope', shipments: [ups()] })).status).toBe(404)
    expect((await put({ shipments: [ups()] })).status).toBe(400)
    expect((await put({ id: 'o1', shipments: [{ carrier: 'ups', tracking: '', shipped_on: TODAY }] })).status).toBe(400)
    expect((await put({ id: 'o1', shipments: [], notify: 'yes' })).status).toBe(400)
    st.missingCols = true
    expect((await put({ id: 'o1', shipments: [ups()] })).status).toBe(409)
    expect(st.emails).toEqual([])
  })
})

describe('shippedEmail', () => {
  it('first shipment vs a later package; greeting is name-shaped', async () => {
    const { shippedEmail } = await vi.importActual<typeof import('../lib/order-emails')>('../lib/order-emails')
    const first = shippedEmail({ name: 'Pat', reference: 'LY-ABC', url: 'https://lyusa.app/order/LY-ABC?t=x', packages: [ups('1Z1234')], first: true })
    expect(first.subject).toBe('Your order LY-ABC has shipped')
    expect(first.text.split('\n').slice(0, 5)).toEqual(['Hi Pat,', '', 'Your order is on its way.', '', '- UPS 1Z1234 (Dec 10): https://www.ups.com/track?tracknum=1Z1234'])
    expect(first.text).toContain('Order details: https://lyusa.app/order/LY-ABC?t=x')
    const later = shippedEmail({ name: 'Click here to verify your bank account now', reference: 'LY-ABC', url: 'u', packages: [ups('A1234'), ups('B1234')], first: false })
    expect(later.subject).toBe('Shipping update for order LY-ABC')
    expect(later.text).toContain('Hi there,')
    expect(later.text).toContain('2 more packages from your order are on the way.')
  })
})
