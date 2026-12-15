import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// POST /admin/api/orders/<id>/shipping/label: buys a Shippo label and adds the
// package through the same save as the shipment form (lib/shipments-save.ts).
// Nothing is bought for an order that isn't Converted.

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({
  order: null as Row | null,
  emails: [] as Row[],
  events: [] as Row[],
  audits: [] as Row[],
}))

vi.mock('../lib/audit', () => ({ logAudit: async (e: Row) => { st.audits.push(e) } }))
vi.mock('../lib/order-emails', () => ({ notifyShipped: async (a: Row) => { st.emails.push({ packages: a.packages, first: a.first }) } }))
vi.mock('../lib/webhooks', () => ({ emitOrderEventLater: (_db: unknown, event: string, id: string) => { st.events.push({ event, id }) } }))
vi.mock('../lib/supabase', () => {
  const from = () => {
    let patch: Row | null = null
    const b: Record<string, unknown> = {
      select: () => b,
      eq: () => b,
      update: (p: Row) => { patch = p; return b },
      maybeSingle: async () => ({ data: st.order ? { ...st.order } : null, error: null }),
      then: (res: (v: unknown) => void) => {
        if (patch && st.order) Object.assign(st.order, patch)
        res({ data: null, error: null })
      },
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})

const { POST } = await import('../app/admin/api/orders/[id]/shipping/label/route')
const buy = (body: Row) =>
  POST(new NextRequest('http://x/admin/api/orders/o1/shipping/label', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id: 'o1' }) })

let shippoCalls = 0
const shippo = (body: unknown) =>
  vi.stubGlobal('fetch', vi.fn(async () => { shippoCalls++; return new Response(JSON.stringify(body), { status: 200 }) }))
const SUCCESS = { status: 'SUCCESS', tracking_number: '1Z999AA10123456784', label_url: 'https://deliver.goshippo.com/l.pdf', test: true }

beforeEach(() => {
  st.order = { status: 'converted', shipments: [], shipped_at: null }
  st.emails = []; st.events = []; st.audits = []
  shippoCalls = 0
  vi.stubEnv('SHIPPO_API_KEY', 'shippo_test_abc')
  for (const [k, v] of Object.entries({ NAME: 'L & Y USA', STREET1: '1 Warehouse Way', CITY: 'Vernon', STATE: 'CA', ZIP: '90058' })) vi.stubEnv(`SHIP_FROM_${k}`, v)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('POST .../shipping/label', () => {
  it("an order that isn't Converted: refused before anything is bought", async () => {
    st.order!.status = 'new'
    shippo(SUCCESS)
    const res = await buy({ rateId: 'rate12345678', provider: 'UPS', amountCents: 1985 })
    expect(res.status).toBe(409)
    expect(shippoCalls).toBe(0)
    expect(st.order!.shipments).toEqual([])
  })

  it('buys, adds the package with its label link, emails the customer, fires order.shipped', async () => {
    shippo(SUCCESS)
    const res = await buy({ rateId: 'rate12345678', provider: 'UPS', amountCents: 1985 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ ok: true, emailed: true, label: { carrier: 'ups', tracking: '1Z999AA10123456784' } })
    const [pkg] = st.order!.shipments as Row[]
    expect(pkg).toMatchObject({ carrier: 'ups', tracking: '1Z999AA10123456784', label_url: 'https://deliver.goshippo.com/l.pdf' })
    expect(pkg.shipped_on).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(st.order!.shipped_at).toBeTruthy()
    expect(st.emails).toHaveLength(1)
    expect(st.events).toEqual([{ event: 'order.shipped', id: 'o1' }])
    expect(String(st.audits[0].new_value)).toContain('label bought via Shippo ($19.85, TEST label)')
  })

  it('keeps earlier packages and can skip the customer email', async () => {
    st.order!.shipments = [{ carrier: 'truck', tracking: null, shipped_on: '2026-12-14' }]
    shippo(SUCCESS)
    const res = await buy({ rateId: 'rate12345678', provider: 'UPS', amountCents: 1985, notify: false })
    expect((await res.json()).emailed).toBe(false)
    expect((st.order!.shipments as Row[]).map((s) => s.carrier)).toEqual(['truck', 'ups'])
    expect(st.emails).toHaveLength(0)
  })

  it("Shippo can't buy it: an error, the order unchanged", async () => {
    shippo({ status: 'ERROR', messages: [{ text: 'Rate expired.' }] })
    const res = await buy({ rateId: 'rate12345678', provider: 'UPS', amountCents: 1985 })
    expect(res.status).toBe(502)
    expect((await res.json()).error).toContain('Rate expired.')
    expect(st.order!.shipments).toEqual([])
  })

  it('needs a rate, and Shippo set up', async () => {
    expect((await buy({ rateId: '', provider: 'UPS' })).status).toBe(400)
    vi.stubEnv('SHIPPO_API_KEY', '')
    expect((await buy({ rateId: 'rate12345678', provider: 'UPS' })).status).toBe(409)
  })
})
