// "Before converting" checklist on the admin order page. Converting is
// one-way (stock comes off, the order queues for QuickBooks), so this lists
// what's worth a look first. Read-only: it changes nothing and blocks
// nothing except through the existing manager-approval hold; the Converted
// button only asks to confirm when something is flagged.

import { ilikeExact } from '@/lib/order-access'
import { certStatusLabel, isExpired, type ResaleCertificate } from '@/lib/resale-certificates'
import type { HoldState } from '@/lib/manager-approval'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any; rpc: (fn: string, args: Record<string, unknown>) => any }

/** "Bigger than usual" = more than this many times their median invoice. */
export const BIG_ORDER_FACTOR = 3
/** Fewer invoices than this and there's no "usual" to compare with. */
export const MIN_INVOICES_TO_COMPARE = 3

export type QbMatch =
  | { kind: 'linked'; name: string | null }
  | { kind: 'auto'; name: string }
  | { kind: 'review'; name: string; candidates: number | null }
  | { kind: 'new'; lookupName: string }
  | { kind: 'unknown' }

export interface ChecklistInput {
  subtotalCents: number
  priorWebsiteOrders: number
  /** QuickBooks invoices in the last 12 months for the matched customer; null when there's no match. */
  invoices: { count: number; medianCents: number | null } | null
  qb: QbMatch
  /** Lines over the product's stock right now. */
  shortLines: { sku: string; qty: number; stock: number }[]
  cert: Pick<ResaleCertificate, 'status' | 'expires_on' | 'state'> | null
  shipState: string | null
  hold: Pick<HoldState, 'held' | 'needsApproval' | 'approvedBy'>
  promoCode: string | null
}

export interface CheckItem {
  key: string
  level: 'ok' | 'warn' | 'info'
  title: string
  detail?: string
}

const money = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

export function median(xs: number[]): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2)
}

/** The checklist rows, in a fixed order. Pure. */
export function buildChecklist(i: ChecklistInput): CheckItem[] {
  const out: CheckItem[] = []
  const invoiceCount = i.invoices?.count ?? 0

  // 1. Who is this?
  const knownInQb = i.qb.kind === 'linked' || i.qb.kind === 'auto'
  if (i.priorWebsiteOrders === 0 && invoiceCount === 0 && knownInQb) {
    out.push({ key: 'customer', level: 'info', title: 'Existing QuickBooks customer', detail: 'First order on the site, and no QuickBooks invoices in the last 12 months.' })
  } else if (i.priorWebsiteOrders === 0 && invoiceCount === 0) {
    out.push({ key: 'customer', level: 'warn', title: 'New customer', detail: 'No other orders on the site and no QuickBooks invoices in the last 12 months.' })
  } else {
    out.push({
      key: 'customer',
      level: 'ok',
      title: 'Returning customer',
      detail: `${plural(i.priorWebsiteOrders, 'other website order')}, ${plural(invoiceCount, 'QuickBooks invoice')} in 12 months.`,
    })
  }

  // 2. Order size against their usual.
  const med = i.invoices?.medianCents ?? null
  if (invoiceCount >= MIN_INVOICES_TO_COMPARE && med && med > 0) {
    if (i.subtotalCents > med * BIG_ORDER_FACTOR) {
      out.push({ key: 'size', level: 'warn', title: 'Bigger than usual', detail: `${money(i.subtotalCents)} against their typical invoice of ${money(med)}.` })
    } else {
      out.push({ key: 'size', level: 'ok', title: 'Usual order size', detail: `Their typical invoice is ${money(med)}.` })
    }
  } else if (i.priorWebsiteOrders > 0 || invoiceCount > 0) {
    out.push({ key: 'size', level: 'info', title: 'Order size', detail: `Not enough QuickBooks invoices to compare (needs ${MIN_INVOICES_TO_COMPARE}).` })
  }

  // 3. Stock now.
  if (i.shortLines.length) {
    const list = i.shortLines.slice(0, 5).map((l) => `${l.sku} (ordered ${l.qty}, ${l.stock} in stock)`).join(', ')
    out.push({ key: 'stock', level: 'warn', title: `${plural(i.shortLines.length, 'item')} over current stock`, detail: list + (i.shortLines.length > 5 ? ', …' : '') + '. Confirm timing with the customer.' })
  } else {
    out.push({ key: 'stock', level: 'ok', title: 'All items in stock' })
  }

  // 4. Resale certificate.
  const ship = i.shipState?.trim().toUpperCase() || null
  if (!i.cert) {
    out.push({ key: 'cert', level: 'info', title: 'No resale certificate on file', detail: 'QuickBooks charges tax as it normally would for this customer.' })
  } else {
    const label = certStatusLabel(i.cert)
    if (isExpired(i.cert) || i.cert.status !== 'verified') {
      out.push({ key: 'cert', level: 'warn', title: `Resale certificate: ${label}`, detail: `${i.cert.state} certificate${i.cert.expires_on ? `, expires ${i.cert.expires_on}` : ''}.` })
    } else if (ship && ship !== i.cert.state.toUpperCase()) {
      out.push({ key: 'cert', level: 'warn', title: 'Resale certificate is for another state', detail: `Ships to ${ship}; the certificate is for ${i.cert.state}.` })
    } else {
      out.push({ key: 'cert', level: 'ok', title: 'Resale certificate verified', detail: `${i.cert.state}${i.cert.expires_on ? `, expires ${i.cert.expires_on}` : ''}.` })
    }
  }

  // 5. Which QuickBooks customer it will go to.
  switch (i.qb.kind) {
    case 'linked':
      out.push({ key: 'qb', level: 'ok', title: 'QuickBooks customer linked', detail: i.qb.name ? `Goes to “${i.qb.name}”.` : undefined })
      break
    case 'auto':
      out.push({ key: 'qb', level: 'ok', title: 'QuickBooks customer found', detail: `Exact match: “${i.qb.name}”. Linked when it syncs.` })
      break
    case 'review':
      out.push({
        key: 'qb',
        level: 'warn',
        title: 'QuickBooks customer needs a choice',
        detail:
          i.qb.candidates && i.qb.candidates > 1
            ? `${i.qb.candidates} QuickBooks customers share this email or name. The sync will wait on Admin → QuickBooks for you to pick.`
            : `Close to “${i.qb.name}” but not exact. The sync will wait on Admin → QuickBooks for you to confirm.`,
      })
      break
    case 'new':
      out.push({ key: 'qb', level: 'warn', title: 'No QuickBooks customer found', detail: `QuickBooks looks up “${i.qb.lookupName}” and creates a new customer if there isn’t one. Link them on Admin → QuickBooks first if they already exist.` })
      break
    default:
      break
  }

  // 6. Rep custom prices (migration 0112).
  if (i.hold.needsApproval) {
    out.push(
      i.hold.held
        ? { key: 'prices', level: 'warn', title: 'Rep custom prices waiting for approval', detail: 'Converted is blocked until they are approved above.' }
        : { key: 'prices', level: 'ok', title: 'Rep custom prices approved', detail: i.hold.approvedBy ? `By ${i.hold.approvedBy}.` : undefined },
    )
  }

  // 7. Promo code.
  if (i.promoCode) out.push({ key: 'promo', level: 'info', title: `Promo code ${i.promoCode} applied` })

  return out
}

interface OrderLike {
  id: string
  customer_email: string
  customer_name: string
  customer_company: string | null
  subtotal_cents: number
  ship_state?: string | null
  promo_code?: string | null
}

/** Everything buildChecklist needs, read-only. Each part fails soft to "unknown". */
export async function loadChecklistInput(
  db: Db,
  order: OrderLike,
  items: { sku: string; qty: number }[],
  hold: ChecklistInput['hold'],
  cert: ChecklistInput['cert'],
  now = new Date(),
): Promise<ChecklistInput> {
  const email = order.customer_email.trim()

  let priorWebsiteOrders = 0
  try {
    const { data } = await db
      .from('order_requests')
      .select('id')
      .ilike('customer_email', ilikeExact(email))
      .neq('id', order.id)
      .is('dismissed_at', null)
      .limit(500)
    priorWebsiteOrders = (data ?? []).length
  } catch {
    /* leave 0 */
  }

  // Same order of lookups as the QuickBooks sync (app/api/qbwc/route.ts):
  // an existing link, then qb_match_customer (a read-only function).
  let qb: QbMatch = { kind: 'unknown' }
  let listId: string | null = null
  const lookupName = (order.customer_company || order.customer_name || '').trim()
  try {
    const { data: link } = await db
      .from('qb_customer_links')
      .select('qb_customer_list_id, qb_customer_full_name')
      .ilike('email', ilikeExact(email))
      .maybeSingle()
    if (link?.qb_customer_list_id) {
      qb = { kind: 'linked', name: link.qb_customer_full_name ?? null }
      listId = link.qb_customer_list_id
    } else {
      const { data: m, error } = await db.rpc('qb_match_customer', { p_email: email, p_name: lookupName }).maybeSingle()
      if (!error) {
        if (m?.tier === 'email' || m?.tier === 'name') {
          qb = { kind: 'auto', name: m.matched_name }
          listId = m.qb_customer_list_id
        } else if (m?.tier === 'fuzzy' || m?.tier === 'ambiguous') {
          qb = { kind: 'review', name: m.matched_name, candidates: m.tier === 'ambiguous' ? (m.candidate_count ?? null) : null }
        } else {
          qb = { kind: 'new', lookupName }
        }
      }
    }
  } catch {
    /* unknown */
  }

  let invoices: ChecklistInput['invoices'] = null
  if (listId) {
    try {
      const since = new Date(now.getTime() - 365 * 86_400_000).toISOString().slice(0, 10)
      const { data, error } = await db
        .from('qb_invoices')
        .select('subtotal_cents')
        .eq('customer_list_id', listId)
        .gte('txn_date', since)
        .limit(2000)
      if (!error) {
        const amounts = ((data ?? []) as { subtotal_cents: number | null }[]).map((r) => r.subtotal_cents).filter((c): c is number => typeof c === 'number')
        invoices = { count: (data ?? []).length, medianCents: median(amounts) }
      }
    } catch {
      /* null */
    }
  }

  const shortLines: ChecklistInput['shortLines'] = []
  const skus = [...new Set(items.map((i) => i.sku))]
  if (skus.length) {
    try {
      const { data } = await db.from('products').select('sku, stock_qty').in('sku', skus)
      const stock = new Map(((data ?? []) as { sku: string; stock_qty: number | null }[]).map((p) => [p.sku, p.stock_qty ?? 0]))
      const wanted = new Map<string, number>()
      for (const it of items) wanted.set(it.sku, (wanted.get(it.sku) ?? 0) + it.qty)
      for (const [sku, qty] of wanted) {
        const s = stock.get(sku)
        if (s !== undefined && qty > s) shortLines.push({ sku, qty, stock: Math.max(0, s) })
      }
    } catch {
      /* none */
    }
  }

  return {
    subtotalCents: order.subtotal_cents,
    priorWebsiteOrders,
    invoices,
    qb,
    shortLines,
    cert,
    shipState: order.ship_state ?? null,
    hold,
    promoCode: order.promo_code ?? null,
  }
}
