import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buyLabel, carrierFromProvider, getRates, shipFromAddress, shippoConfigured, shippoTestMode, ShippoError } from '../lib/shippo'
import { cleanParcels, MAX_PARCEL_LB, suggestParcels, type ParcelProduct } from '../lib/shipping-parcels'
import { cleanLabelUrl, cleanShipments } from '../lib/shipments'

// Shippo rates + labels (lib/shippo.ts), the boxes they're quoted on
// (lib/shipping-parcels.ts), and a bought label's link on a package.

const FROM = { name: 'L & Y USA', street1: '1 Warehouse Way', city: 'Vernon', state: 'CA', zip: '90058', country: 'US' }
const TO = { name: 'Pat', company: 'Pat Co', street1: '9 Test Ave', city: 'Fresno', state: 'CA', zip: '93701', country: 'US' }
const BOX = { length: 20, width: 15, height: 12, weight: 30 }

let calls: { url: string; init: RequestInit }[] = []
const respond = (body: unknown, status = 200) =>
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  }))

beforeEach(() => {
  calls = []
  vi.stubEnv('SHIPPO_API_KEY', 'shippo_test_abc123')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('setup', () => {
  it('needs the key AND a full ship-from address', () => {
    expect(shipFromAddress()).toBeNull()
    expect(shippoConfigured()).toBe(false)
    for (const [k, v] of Object.entries({ NAME: 'L & Y USA', STREET1: '1 Warehouse Way', CITY: 'Vernon', STATE: 'CA', ZIP: '90058' })) vi.stubEnv(`SHIP_FROM_${k}`, v)
    expect(shipFromAddress()).toMatchObject({ name: 'L & Y USA', city: 'Vernon', country: 'US' })
    expect(shippoConfigured()).toBe(true)
    vi.stubEnv('SHIPPO_API_KEY', '')
    expect(shippoConfigured()).toBe(false)
  })

  it('test mode is a shippo_test_ key', () => {
    expect(shippoTestMode()).toBe(true)
    vi.stubEnv('SHIPPO_API_KEY', 'shippo_live_xyz')
    expect(shippoTestMode()).toBe(false)
  })

  it('maps providers to our carriers', () => {
    expect(['UPS', 'FedEx', 'USPS', 'DHL Express'].map(carrierFromProvider)).toEqual(['ups', 'fedex', 'usps', 'other'])
  })
})

describe('getRates', () => {
  it('POSTs /shipments the way the spec says, and returns rates cheapest first', async () => {
    respond({
      rates: [
        { object_id: 'rate_fedex_ground', amount: '24.10', currency: 'USD', provider: 'FedEx', servicelevel: { name: 'Ground', token: 'fedex_ground' }, estimated_days: 3 },
        { object_id: 'rate_ups_ground', amount: '19.85', currency: 'USD', provider: 'UPS', servicelevel: { name: 'Ground', token: 'ups_ground' }, estimated_days: 4 },
        { object_id: 'bad', amount: 'n/a', provider: 'USPS' },
      ],
      messages: [{ source: 'DHL', text: 'DHL did not respond.' }],
    })
    const { rates, messages } = await getRates(FROM, TO, [BOX])
    expect(calls[0].url).toBe('https://api.goshippo.com/shipments')
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.Authorization).toBe('ShippoToken shippo_test_abc123')
    expect(headers['SHIPPO-API-VERSION']).toBe('2018-02-08')
    const body = JSON.parse(String(calls[0].init.body))
    expect(body.async).toBe(false)
    expect(body.address_from).toMatchObject({ name: 'L & Y USA', street1: '1 Warehouse Way', zip: '90058', country: 'US' })
    expect(body.parcels).toEqual([{ length: '20', width: '15', height: '12', distance_unit: 'in', weight: '30', mass_unit: 'lb' }])
    expect(rates.map((r) => [r.id, r.amountCents, r.carrier, r.service, r.estimatedDays])).toEqual([
      ['rate_ups_ground', 1985, 'ups', 'Ground', 4],
      ['rate_fedex_ground', 2410, 'fedex', 'Ground', 3],
    ])
    expect(messages).toEqual(['DHL did not respond.'])
  })

  it('a refusal or no key is a ShippoError', async () => {
    respond({ detail: 'Invalid token' }, 401)
    await expect(getRates(FROM, TO, [BOX])).rejects.toBeInstanceOf(ShippoError)
    vi.stubEnv('SHIPPO_API_KEY', '')
    await expect(getRates(FROM, TO, [BOX])).rejects.toThrow(/no Shippo key/)
  })
})

describe('buyLabel', () => {
  it('POSTs /transactions for a 4x6 PDF and returns tracking + label', async () => {
    respond({ status: 'SUCCESS', tracking_number: '1Z999AA10123456784', label_url: 'https://deliver.goshippo.com/label.pdf', tracking_url_provider: 'https://www.ups.com/track?x', test: true })
    const label = await buyLabel('rate_ups_ground', 'UPS')
    expect(calls[0].url).toBe('https://api.goshippo.com/transactions')
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ rate: 'rate_ups_ground', label_file_type: 'PDF_4x6', async: false })
    expect(label).toEqual({ carrier: 'ups', tracking: '1Z999AA10123456784', labelUrl: 'https://deliver.goshippo.com/label.pdf', trackingUrl: 'https://www.ups.com/track?x', test: true })
  })

  it("a transaction that isn't SUCCESS is an error with the carrier's message", async () => {
    respond({ status: 'ERROR', messages: [{ text: 'Address could not be validated.' }] })
    await expect(buyLabel('rate_x', 'UPS')).rejects.toThrow('The label wasn’t bought: Address could not be validated.')
  })
})

describe('suggestParcels', () => {
  const products = new Map<string, ParcelProduct>([
    ['F1', { sku: 'F1', name: 'Bow - 1/pk 12bx/cs', case_length_in: 20, case_width_in: 15, case_height_in: 12, case_weight_lb: 30 }],
    ['F2', { sku: 'F2', name: 'Box - 1/pk 6bx/cs', case_length_in: null, case_width_in: null, case_height_in: null, case_weight_lb: null }],
  ])

  it('a box per full case, leftovers in one mixed box, products without measurements listed', () => {
    const { parcels, missing } = suggestParcels(
      [{ sku: 'F1', name: 'Bow - 1/pk 12bx/cs', qty: 27 }, { sku: 'F2', name: 'Box - 1/pk 6bx/cs', qty: 6 }, { sku: 'F3', name: 'Loose', qty: 1 }],
      products,
    )
    expect(parcels.map((p) => [p.note, p.weight, p.estimated])).toEqual([
      ['F1 case 1 of 2', 30, false],
      ['F1 case 2 of 2', 30, false],
      ['Mixed box: loose pieces (F1)', 7.5, true],
    ])
    expect(missing).toEqual(['F2', 'F3'])
  })

  it('leftovers from many products share boxes of up to 50 lb, sized to the largest carton', () => {
    const many = new Map<string, ParcelProduct>()
    const items = []
    for (let i = 1; i <= 15; i++) {
      many.set(`S${i}`, { sku: `S${i}`, name: 'Item - 1/pk 10bx/cs', case_length_in: 10 + i, case_width_in: 10, case_height_in: 10, case_weight_lb: 80 })
      items.push({ sku: `S${i}`, name: 'Item - 1/pk 10bx/cs', qty: 1 }) // 8 lb each, 120 lb loose
    }
    const { parcels } = suggestParcels(items, many)
    expect(parcels).toHaveLength(3) // 120 lb -> 3 boxes of 40 lb
    expect(parcels.every((p) => p.estimated && p.weight === 40 && p.length === 25)).toBe(true)
    expect(parcels[0].note).toBe('Mixed box 1 of 3: loose pieces (S1, S2, S3 +12 more)')
  })
})

describe('cleanParcels', () => {
  it('accepts sane boxes, refuses empty, bad sizes and over the parcel limit', () => {
    expect(cleanParcels([{ length: '20', width: 15, height: 12, weight: '30.04' }])).toEqual({ parcels: [{ length: 20, width: 15, height: 12, weight: 30 }] })
    expect(cleanParcels([])).toHaveProperty('error')
    expect(cleanParcels([{ length: 0, width: 15, height: 12, weight: 30 }])).toHaveProperty('error')
    expect(cleanParcels([{ length: 20, width: 15, height: 12, weight: MAX_PARCEL_LB + 1 }])).toMatchObject({ error: expect.stringContaining('freight') })
  })
})

describe("a bought label's link on a package", () => {
  it('kept only for an https goshippo.com link', () => {
    expect(cleanLabelUrl('https://deliver.goshippo.com/abc.pdf')).toBe('https://deliver.goshippo.com/abc.pdf')
    expect(cleanLabelUrl('http://deliver.goshippo.com/abc.pdf')).toBeNull()
    expect(cleanLabelUrl('https://evil.example/goshippo.com.pdf')).toBeNull()
    expect(cleanLabelUrl('https://goshippo.com.evil.com/x')).toBeNull()
    const r = cleanShipments([{ carrier: 'ups', tracking: '1Z999', shipped_on: '2026-12-15', label_url: 'https://deliver.goshippo.com/a.pdf' }, { carrier: 'ups', tracking: '1Z998', shipped_on: '2026-12-15', label_url: 'javascript:alert(1)' }], '2026-12-15')
    expect(r).toEqual({ shipments: [
      { carrier: 'ups', tracking: '1Z999', shipped_on: '2026-12-15', label_url: 'https://deliver.goshippo.com/a.pdf' },
      { carrier: 'ups', tracking: '1Z998', shipped_on: '2026-12-15' },
    ] })
  })
})
