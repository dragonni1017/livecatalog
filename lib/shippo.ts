// Shippo (https://docs.goshippo.com): live UPS / FedEx / USPS rates and label
// purchase for the office, on the admin order page (2026-12-15). Plain fetch
// against the REST API, per its OpenAPI spec (public-api.yaml):
//   POST /shipments     { address_from, address_to, parcels, async:false } -> rates[]
//   POST /transactions  { rate, label_file_type, async:false }             -> label
// Auth "Authorization: ShippoToken <key>", version header SHIPPO-API-VERSION.
//
// Off (everything hidden) unless the server has SHIPPO_API_KEY and a full
// ship-from address (SHIP_FROM_*). A test key ("shippo_test_…") buys free,
// fake labels; a live key buys real ones, charged to the Shippo account.

import type { Carrier } from './shipments'

const BASE = 'https://api.goshippo.com'
const API_VERSION = '2018-02-08'
const TIMEOUT_MS = 30_000

export interface ShipAddress {
  name: string
  company?: string | null
  street1: string
  street2?: string | null
  city: string
  state: string
  zip: string
  country: string
  phone?: string | null
  email?: string | null
}

export interface Parcel {
  length: number
  width: number
  height: number
  /** Pounds. */
  weight: number
}

export interface ShippingRate {
  id: string
  /** Cents, from Shippo's "amount" (a decimal string in USD). */
  amountCents: number
  currency: string
  carrier: Carrier
  /** "UPS", "FedEx", "USPS", … as Shippo names it. */
  provider: string
  service: string
  estimatedDays: number | null
}

export interface ShippingLabel {
  carrier: Carrier
  tracking: string
  labelUrl: string
  trackingUrl: string | null
  test: boolean
}

export function shippoKey(): string | null {
  return process.env.SHIPPO_API_KEY?.trim() || null
}

export function shippoTestMode(): boolean {
  return (shippoKey() ?? '').startsWith('shippo_test_')
}

/** The warehouse address labels ship from, or null until every required part is set. */
export function shipFromAddress(): ShipAddress | null {
  const e = process.env
  const a: ShipAddress = {
    name: e.SHIP_FROM_NAME?.trim() ?? '',
    company: e.SHIP_FROM_COMPANY?.trim() || null,
    street1: e.SHIP_FROM_STREET1?.trim() ?? '',
    street2: e.SHIP_FROM_STREET2?.trim() || null,
    city: e.SHIP_FROM_CITY?.trim() ?? '',
    state: e.SHIP_FROM_STATE?.trim() ?? '',
    zip: e.SHIP_FROM_ZIP?.trim() ?? '',
    country: 'US',
    phone: e.SHIP_FROM_PHONE?.trim() || null,
    email: e.SHIP_FROM_EMAIL?.trim() || null,
  }
  return a.name && a.street1 && a.city && a.state && a.zip ? a : null
}

export function shippoConfigured(): boolean {
  return !!shippoKey() && !!shipFromAddress()
}

/** Shippo's provider name -> our carrier list (lib/shipments.ts). */
export function carrierFromProvider(provider: string): Carrier {
  const p = provider.trim().toLowerCase()
  if (p === 'ups') return 'ups'
  if (p === 'fedex') return 'fedex'
  if (p === 'usps') return 'usps'
  return 'other'
}

export class ShippoError extends Error {}

async function call(path: string, body: unknown): Promise<Record<string, unknown>> {
  const key = shippoKey()
  if (!key) throw new ShippoError('Shipping labels aren’t set up (no Shippo key).')
  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { Authorization: `ShippoToken ${key}`, 'Content-Type': 'application/json', 'SHIPPO-API-VERSION': API_VERSION },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (err) {
    throw new ShippoError(`Shippo didn’t answer (${err instanceof Error ? err.name : 'network error'}). Try again.`)
  }
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!res.ok || !data) {
    const detail = data ? JSON.stringify(data).slice(0, 300) : `HTTP ${res.status}`
    throw new ShippoError(`Shippo refused the request: ${detail}`)
  }
  return data
}

const toShippoAddress = (a: ShipAddress) => ({
  name: a.name,
  company: a.company ?? undefined,
  street1: a.street1,
  street2: a.street2 ?? undefined,
  city: a.city,
  state: a.state,
  zip: a.zip,
  country: a.country,
  phone: a.phone ?? undefined,
  email: a.email ?? undefined,
})

const messagesOf = (d: Record<string, unknown>): string[] =>
  (Array.isArray(d.messages) ? d.messages : [])
    .map((m) => (m && typeof m === 'object' ? String((m as { text?: unknown }).text ?? '') : ''))
    .filter(Boolean)

/** Live rates, cheapest first. Messages are carriers' notes (e.g. one timed out). */
export async function getRates(from: ShipAddress, to: ShipAddress, parcels: Parcel[]): Promise<{ rates: ShippingRate[]; messages: string[] }> {
  const data = await call('/shipments', {
    address_from: toShippoAddress(from),
    address_to: toShippoAddress(to),
    parcels: parcels.map((p) => ({ length: String(p.length), width: String(p.width), height: String(p.height), distance_unit: 'in', weight: String(p.weight), mass_unit: 'lb' })),
    async: false,
  })
  const rates = (Array.isArray(data.rates) ? data.rates : [])
    .map((r: Record<string, unknown>): ShippingRate | null => {
      const amount = Number(r.amount)
      const provider = String(r.provider ?? '')
      const sl = (r.servicelevel ?? {}) as { name?: unknown }
      if (typeof r.object_id !== 'string' || !Number.isFinite(amount)) return null
      return {
        id: r.object_id,
        amountCents: Math.round(amount * 100),
        currency: String(r.currency ?? 'USD'),
        carrier: carrierFromProvider(provider),
        provider,
        service: String(sl.name ?? ''),
        estimatedDays: typeof r.estimated_days === 'number' ? r.estimated_days : null,
      }
    })
    .filter((r): r is ShippingRate => r !== null)
    .sort((a, b) => a.amountCents - b.amountCents)
  return { rates, messages: messagesOf(data) }
}

/** Buys the label for a rate. Throws ShippoError with the carrier's message when it fails. */
export async function buyLabel(rateId: string, provider: string): Promise<ShippingLabel> {
  const data = await call('/transactions', { rate: rateId, label_file_type: 'PDF_4x6', async: false })
  if (data.status !== 'SUCCESS' || typeof data.tracking_number !== 'string' || typeof data.label_url !== 'string') {
    const why = messagesOf(data).join(' ') || `status ${String(data.status ?? 'unknown')}`
    throw new ShippoError(`The label wasn’t bought: ${why}`)
  }
  return {
    carrier: carrierFromProvider(provider),
    tracking: data.tracking_number,
    labelUrl: data.label_url,
    trackingUrl: typeof data.tracking_url_provider === 'string' ? data.tracking_url_provider : null,
    test: data.test === true,
  }
}
