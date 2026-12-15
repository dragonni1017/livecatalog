// Shipment tracking on orders (migration 0116): once an order is Converted,
// the office records its packages; the buyer's order page links each one to
// the carrier's tracking page. Pure helpers plus a tolerant loader: before
// 0116 the columns don't exist and everything reads "not available".

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export const CARRIERS = [
  { value: 'ups', label: 'UPS', needsTracking: true },
  { value: 'fedex', label: 'FedEx', needsTracking: true },
  { value: 'usps', label: 'USPS', needsTracking: true },
  { value: 'truck', label: 'Our truck', needsTracking: false },
  { value: 'pickup', label: 'Customer pickup', needsTracking: false },
  { value: 'other', label: 'Other carrier', needsTracking: false },
] as const
export type Carrier = (typeof CARRIERS)[number]['value']

export interface Shipment {
  carrier: Carrier
  tracking: string | null
  /** yyyy-mm-dd */
  shipped_on: string
  /** The printable label, when it was bought through Shippo (lib/shippo.ts). */
  label_url?: string
}

/** A Shippo-hosted label link (https, *.goshippo.com), or null. */
export function cleanLabelUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 500) return null
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && (u.hostname === 'goshippo.com' || u.hostname.endsWith('.goshippo.com')) ? u.toString() : null
  } catch {
    return null
  }
}

export const MAX_SHIPMENTS = 20

export function carrierLabel(c: string): string {
  return CARRIERS.find((x) => x.value === c)?.label ?? 'Other carrier'
}

/** The carrier's public tracking page, or null when there isn't one (truck, pickup, other). */
export function trackingUrl(s: Pick<Shipment, 'carrier' | 'tracking'>): string | null {
  const t = s.tracking ? encodeURIComponent(s.tracking.replace(/\s+/g, '')) : ''
  if (!t) return null
  switch (s.carrier) {
    case 'ups':
      return `https://www.ups.com/track?tracknum=${t}`
    case 'fedex':
      return `https://www.fedex.com/fedextrack/?trknbr=${t}`
    case 'usps':
      return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${t}`
    default:
      return null
  }
}

function validDay(d: string, today: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false
  const t = new Date(`${d}T00:00:00Z`)
  if (Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== d) return false
  // A day ahead at most (time zones); a year back at most.
  const ms = t.getTime() - new Date(`${today}T00:00:00Z`).getTime()
  return ms <= 86_400_000 && ms >= -366 * 86_400_000
}

/** Validates what the admin form sends. Pure. */
export function cleanShipments(raw: unknown, today: string): { shipments: Shipment[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'shipments must be a list' }
  if (raw.length > MAX_SHIPMENTS) return { error: `At most ${MAX_SHIPMENTS} packages` }
  const out: Shipment[] = []
  for (const [i, r] of raw.entries()) {
    const n = `Package ${i + 1}`
    if (!r || typeof r !== 'object') return { error: `${n}: missing` }
    const { carrier, tracking, shipped_on, label_url } = r as Record<string, unknown>
    const c = CARRIERS.find((x) => x.value === carrier)
    if (!c) return { error: `${n}: pick a carrier` }
    const t = typeof tracking === 'string' ? tracking.trim() : ''
    if (t && !/^[A-Za-z0-9 -]{4,40}$/.test(t)) return { error: `${n}: tracking number should be 4–40 letters or digits` }
    if (!t && c.needsTracking) return { error: `${n}: ${c.label} needs a tracking number` }
    const d = typeof shipped_on === 'string' ? shipped_on : ''
    if (!validDay(d, today)) return { error: `${n}: pick the ship date` }
    // A bought label's link rides along when the office edits packages.
    const label = cleanLabelUrl(label_url)
    out.push({ carrier: c.value, tracking: t || null, shipped_on: d, ...(label ? { label_url: label } : {}) })
  }
  return { shipments: out }
}

/** Packages added in `next` that weren't in `prev` (same carrier + tracking + day). Pure. */
export function newShipments(prev: Shipment[], next: Shipment[]): Shipment[] {
  const key = (s: Shipment) => `${s.carrier}|${s.tracking ?? ''}|${s.shipped_on}`
  const seen = new Set(prev.map(key))
  return next.filter((s) => !seen.has(key(s)))
}

/** One line per package for the email, e.g. "UPS 1Z999 (Dec 10): https://…". Pure. */
export function shipmentLine(s: Shipment): string {
  const day = new Date(`${s.shipped_on}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const url = trackingUrl(s)
  return `- ${carrierLabel(s.carrier)}${s.tracking ? ` ${s.tracking}` : ''} (${day})${url ? `: ${url}` : ''}`
}

export interface OrderShipping {
  /** false before migration 0116: the shipping box and buyer section hide. */
  available: boolean
  shipments: Shipment[]
  shippedAt: string | null
}

/** An order's packages. Never throws. */
export async function loadShipping(db: Db, orderId: string): Promise<OrderShipping> {
  try {
    const { data, error } = await db.from('order_requests').select('shipments, shipped_at').eq('id', orderId).maybeSingle()
    if (error || !data) return { available: false, shipments: [], shippedAt: null }
    return { available: true, shipments: Array.isArray(data.shipments) ? (data.shipments as Shipment[]) : [], shippedAt: data.shipped_at ?? null }
  } catch {
    return { available: false, shipments: [], shippedAt: null }
  }
}

/** Ids of shipped orders, for the orders list; null before 0116. Never throws. */
export async function shippedIds(db: Db): Promise<string[] | null> {
  try {
    const { data, error } = await db.from('order_requests').select('id').not('shipped_at', 'is', null).limit(10000)
    if (error) return null
    return ((data ?? []) as { id: string }[]).map((r) => r.id)
  } catch {
    return null
  }
}
