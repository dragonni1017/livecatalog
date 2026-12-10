// Outbound webhooks for order events (migration 0113, /admin/webhooks).
//
// When an order is placed (order.created) or its status changes
// (order.status_changed), every active endpoint subscribed to that event gets
// a POST with a JSON body, signed with the endpoint's secret:
//   X-LYUSA-Event: order.created
//   X-LYUSA-Delivery: <delivery id>   (same id on a resend: dedupe on it)
//   X-LYUSA-Timestamp: <unix seconds>
//   X-LYUSA-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>">
// A 2xx answer within 8 s counts as sent; anything else is failed and can be
// resent from the admin page. Redirects are not followed. Emitting never
// throws and never delays the caller's response (callers use after()).

import { createHmac, randomBytes } from 'crypto'
import { after } from 'next/server'
import { ORDER_EVENTS, type Delivery, type Endpoint, type OrderEvent, type WebhookEvent } from '@/lib/webhook-events'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export { ORDER_EVENTS, EVENT_LABEL, type OrderEvent, type WebhookEvent, type Endpoint, type Delivery } from '@/lib/webhook-events'
export const TIMEOUT_MS = 8000
export const SECRET_PREFIX = 'whsec_'

export const isMissingTable = (e: { code?: string } | null | undefined) => !!e && (e.code === 'PGRST205' || e.code === '42P01')

// ── URL check ────────────────────────────────────────────────────────────────

function privateIPv4(host: string): boolean {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
}

/**
 * An endpoint URL, or why not: https only, no user:password, and not this
 * machine or a private network address (an admin typo shouldn't make the
 * server call its own internals). Hostnames are not resolved here.
 */
export function checkWebhookUrl(raw: unknown): { url: string } | { error: string } {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (!s) return { error: 'Enter the URL to send to.' }
  if (s.length > 500) return { error: 'That URL is too long.' }
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return { error: 'That isn’t a valid URL.' }
  }
  if (u.protocol !== 'https:') return { error: 'Use an https:// URL.' }
  if (u.username || u.password) return { error: 'Leave the user name and password out of the URL.' }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || (!host.includes('.') && !host.includes(':'))) {
    return { error: 'Use a public address, not a local one.' }
  }
  if (privateIPv4(host) || host === '::1' || host === '::' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host) || /^::ffff:/.test(host)) {
    return { error: 'Use a public address, not a private network one.' }
  }
  return { url: u.toString() }
}

export function cleanEvents(raw: unknown): OrderEvent[] {
  const list = Array.isArray(raw) ? raw : []
  return ORDER_EVENTS.filter((e) => list.includes(e))
}

export function newSecret(): string {
  return SECRET_PREFIX + randomBytes(24).toString('hex')
}

/** Hex HMAC-SHA256 of "<timestamp>.<body>". */
export function sign(secret: string, timestamp: number, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
}

// ── Payload ─────────────────────────────────────────────────────────────────

interface OrderRow {
  id: string
  reference_code: string
  status: string
  created_at: string
  customer_name: string | null
  customer_email: string | null
  customer_phone: string | null
  customer_company: string | null
  po_number: string | null
  notes: string | null
  placed_by_rep: string | null
  subtotal_cents: number | null
  ship_address1: string | null
  ship_address2: string | null
  ship_city: string | null
  ship_state: string | null
  ship_zip: string | null
}
interface ItemRow { sku: string; name: string; qty: number; unit_price_cents: number; line_total_cents: number; order_unit?: string | null; unit_size?: number | null }

const ORDER_COLS = 'id, reference_code, status, created_at, customer_name, customer_email, customer_phone, customer_company, po_number, notes, placed_by_rep, subtotal_cents, ship_address1, ship_address2, ship_city, ship_state, ship_zip'

/** The order as sent in every order event. Pure. */
export function orderPayload(o: OrderRow, items: ItemRow[]) {
  return {
    id: o.id,
    reference: o.reference_code,
    status: o.status,
    placed_at: o.created_at,
    customer: { name: o.customer_name, email: o.customer_email, phone: o.customer_phone, company: o.customer_company },
    po_number: o.po_number,
    notes: o.notes,
    placed_by_rep: o.placed_by_rep,
    ship_to: o.ship_address1
      ? { address1: o.ship_address1, address2: o.ship_address2, city: o.ship_city, state: o.ship_state, zip: o.ship_zip, country: 'US' }
      : null,
    subtotal_cents: o.subtotal_cents,
    items: items.map((i) => ({
      sku: i.sku,
      name: i.name,
      qty_pieces: i.qty,
      unit: i.order_unit ?? 'pc',
      unit_size: i.unit_size ?? 1,
      unit_price_cents: i.unit_price_cents,
      line_total_cents: i.line_total_cents,
    })),
  }
}

async function loadOrder(db: Db, orderId: string) {
  const { data: o } = await db.from('order_requests').select(ORDER_COLS).eq('id', orderId).maybeSingle()
  if (!o) return null
  // order_unit / unit_size arrived in 0094; fall back without them.
  let items = await db.from('order_items').select('sku, name, qty, unit_price_cents, line_total_cents, order_unit, unit_size').eq('order_id', orderId).order('sku')
  if (items.error) items = await db.from('order_items').select('sku, name, qty, unit_price_cents, line_total_cents').eq('order_id', orderId).order('sku')
  return orderPayload(o as OrderRow, (items.data ?? []) as ItemRow[])
}

// ── Delivery ────────────────────────────────────────────────────────────────

/** POST one delivery to its endpoint and record the outcome. Never throws. */
export async function deliver(
  db: Db,
  delivery: Pick<Delivery, 'id' | 'event' | 'payload' | 'attempts'>,
  endpoint: Pick<Endpoint, 'url' | 'secret'>,
  fetchImpl: typeof fetch = fetch,
  now = new Date(),
): Promise<{ ok: boolean; status: number | null; error: string | null }> {
  const body = JSON.stringify(delivery.payload)
  const ts = Math.floor(now.getTime() / 1000)
  let status: number | null = null
  let error: string | null = null
  try {
    const res = await fetchImpl(endpoint.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'LYUSA-Webhooks/1',
        'X-LYUSA-Event': delivery.event,
        'X-LYUSA-Delivery': delivery.id,
        'X-LYUSA-Timestamp': String(ts),
        'X-LYUSA-Signature': `sha256=${sign(endpoint.secret, ts, body)}`,
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    status = res.status
    if (res.status < 200 || res.status >= 300) error = `HTTP ${res.status}${res.status >= 300 && res.status < 400 ? ' (redirects are not followed)' : ''}`
  } catch (err) {
    const e = err as { name?: string; message?: string }
    error = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? `No answer within ${TIMEOUT_MS / 1000} s` : (e?.message || 'Could not connect').slice(0, 300)
  }
  const ok = !error
  await db
    .from('webhook_deliveries')
    .update({ status: ok ? 'sent' : 'failed', http_status: status, error, attempts: delivery.attempts + 1, last_attempt_at: now.toISOString() })
    .eq('id', delivery.id)
  return { ok, status, error }
}

async function createAndDeliver(db: Db, endpoint: Endpoint, event: WebhookEvent, orderId: string | null, data: unknown, fetchImpl: typeof fetch) {
  const { data: row, error } = await db
    .from('webhook_deliveries')
    .insert({ endpoint_id: endpoint.id, event, order_id: orderId, payload: {}, status: 'pending' })
    .select('id')
    .single()
  if (error || !row) return null
  // The body carries its own delivery id, so the receiver can dedupe.
  const payload = { id: row.id, event, created_at: new Date().toISOString(), data }
  await db.from('webhook_deliveries').update({ payload }).eq('id', row.id)
  return deliver(db, { id: row.id, event, payload, attempts: 0 }, endpoint, fetchImpl)
}

/**
 * Send an order event to every active endpoint that wants it. Never throws;
 * before migration 0113 (or with no endpoints) it does nothing.
 */
export async function emitOrderEvent(
  db: Db,
  event: OrderEvent,
  orderId: string,
  extra: EventExtra = {},
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  try {
    const { data, error } = await db.from('webhook_endpoints').select('id, url, description, events, secret, active, created_at').eq('active', true)
    if (error) return 0
    const endpoints = ((data ?? []) as Endpoint[]).filter((e) => e.events?.includes(event))
    if (!endpoints.length) return 0
    const order = await loadOrder(db, orderId)
    if (!order) return 0
    const payloadData = {
      order,
      ...(event === 'order.status_changed' ? { previous_status: extra.previous_status ?? null } : {}),
      ...(event === 'order.shipped' ? { shipments: extra.shipments ?? [] } : {}),
    }
    let sent = 0
    for (const ep of endpoints) {
      const r = await createAndDeliver(db, ep, event, orderId, payloadData, fetchImpl).catch(() => null)
      if (r?.ok) sent++
    }
    return sent
  } catch (err) {
    console.error('[webhooks] emit failed:', err instanceof Error ? err.message : err)
    return 0
  }
}

/**
 * emitOrderEvent after the response is sent (next/server after()), so a slow
 * endpoint never delays placing or updating an order. Outside a request
 * (tests, scripts) after() throws; then it just runs without waiting.
 */
export function emitOrderEventLater(db: Db, event: OrderEvent, orderId: string, extra: EventExtra = {}): void {
  const job = async () => {
    await emitOrderEvent(db, event, orderId, extra)
  }
  try {
    after(job)
  } catch {
    void job()
  }
}

/** Event-specific fields: previous_status on order.status_changed, every package on order.shipped. */
export interface EventExtra {
  previous_status?: string | null
  shipments?: unknown[]
}

/** "Send test event": a ping with no order. */
export async function sendTest(db: Db, endpointId: string, fetchImpl: typeof fetch = fetch) {
  const { data: ep } = await db.from('webhook_endpoints').select('id, url, description, events, secret, active, created_at').eq('id', endpointId).maybeSingle()
  if (!ep) return null
  return createAndDeliver(db, ep as Endpoint, 'ping', null, { message: 'Test event from the L&Y USA catalog.' }, fetchImpl)
}

/** Resend one delivery as it was (same id, same body, newly signed). */
export async function resendDelivery(db: Db, deliveryId: string, fetchImpl: typeof fetch = fetch) {
  const { data: d } = await db.from('webhook_deliveries').select('id, endpoint_id, event, payload, attempts').eq('id', deliveryId).maybeSingle()
  if (!d) return null
  const { data: ep } = await db.from('webhook_endpoints').select('url, secret').eq('id', d.endpoint_id).maybeSingle()
  if (!ep) return null
  return deliver(db, d, ep, fetchImpl)
}
