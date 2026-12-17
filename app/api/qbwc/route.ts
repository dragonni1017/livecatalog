import { randomUUID } from 'crypto'
import { NextRequest, NextResponse, after } from 'next/server'
import { autoRequestOpenInvoicePull, buildOpenInvoicePullRequest, getOpenInvoicePullState, markPaidNotSeen, updateOpenInvoicePullState } from '@/lib/qb-open-invoice-pull'
import { XMLParser } from 'fast-xml-parser'
import { getAdminClient } from '@/lib/supabase'
import { ilikeExact } from '@/lib/order-access'
import { safeEqual } from '@/lib/request-auth'
import { isQbwcSessionLive } from '@/lib/qbwc-session'
import { logAudit } from '@/lib/audit'
import { taxMemoLine } from '@/lib/sales-tax'
import { autoRequestItemPull, recordQbChanges } from '@/lib/qb-change-capture'
import { maybeRunWooVisibility } from '@/lib/woo-visibility-run'
import { runPendingLiveStockSync } from '@/lib/erply-stock-live'
import { upsertCustomerDirectoryPage } from '@/lib/qb-customer-directory-write'
import {
  autoRequestInvoicePull,
  buildInvoicePullRequest,
  dropInvoiceLinesNotSeen,
  dropInvoicesNotSeen,
  getInvoicePullState,
  restartWithoutLines,
  restartWithoutDetails,
  storeInvoiceLines,
  storeInvoicePage,
  updateInvoicePullState,
} from '@/lib/qb-invoice-pull'
import { autoRequestSalesRepPull, buildSalesRepPullRequest, getSalesRepPullState, storeSalesReps, updateSalesRepPullState } from '@/lib/qb-sales-reps'
import { qbLineParts } from '@/lib/qb-order-lines'
import { itemDirectoryHasBarcode, itemDirectoryHasTimeCreated } from '@/lib/qb-item-directory'
import {
  buildCustomerAddRq,
  buildCustomerFullQueryRq,
  buildCustomerQueryRq,
  buildItemAddRq,
  buildItemFullQueryRq,
  buildItemQueryRq,
  buildSalesOrderAddRq,
  fallbackPoNumber,
  isNotFoundStatus,
  parseCustomerAddRs,
  parseCustomerFullQueryRs,
  parseCustomerQueryRs,
  parseItemAddRs,
  parseInvoicePullRs,
  parseSalesRepQueryRs,
  parseItemFullQueryRs,
  parseItemQueryRs,
  parseSalesOrderAddRs,
  xmlEscape,
  type SalesOrderLine,
} from '@/lib/qbxml'

const CUSTOMER_PULL_PAGE_SIZE = 100
const ITEM_PULL_PAGE_SIZE = 100

// Income account new auto-created items post to (SalesAndPurchase/
// IncomeAccountRef in buildItemAddRq) — must exactly match an account name
// in the target QuickBooks company file's Chart of Accounts. Update this if
// pointing at a company file where that account is named differently.
const QB_INCOME_ACCOUNT_NAME = 'Revenue'

export const dynamic = 'force-dynamic'
// The hourly WordPress show/hide run (~40s) rides on authenticate via after().
export const maxDuration = 300

// SOAP endpoint for Intuit's QuickBooks Web Connector (QBWC) — a Windows
// service on the machine running QuickBooks Desktop that polls this
// endpoint on a schedule and exchanges qbXML to create Sales Orders. QB
// Desktop has no cloud API, so this SOAP round trip is the only integration
// path. Deliberately at the top level (not under /admin) so it's excluded
// from the admin-cookie middleware gate — QBWC is a headless SOAP client
// with no browser session, and authenticates itself via QBWC_USERNAME/
// QBWC_PASSWORD inside authenticate() below, per the QBWC protocol.
//
// Session/conversation state (the ticket from authenticate(), and what the
// most recent sendRequestXML asked QuickBooks for) is stored in
// qb_sessions rather than in memory — this runs on Vercel serverless
// functions, and an in-memory ticket map would not survive cold starts or
// concurrent invocations. See supabase/migrations/0031_qbwc_sync.sql and
// docs/memory/project-rep-price-tier-and-qbwc-plan.md for the full design.

const NS = 'http://developer.intuit.com/'
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true })

type Db = ReturnType<typeof getAdminClient>

function soapEnvelope(bodyInnerXml: string): string {
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">\n` +
    `<soap:Body>\n${bodyInnerXml}\n</soap:Body>\n</soap:Envelope>`
  )
}

function simpleResult(op: string, resultTag: string, value: string): string {
  return soapEnvelope(`<${op}Response xmlns="${NS}"><${resultTag}>${value}</${resultTag}></${op}Response>`)
}

function authenticateResult(ticket: string, second: string): string {
  return soapEnvelope(
    `<authenticateResponse xmlns="${NS}"><authenticateResult><string>${xmlEscape(ticket)}</string><string>${xmlEscape(second)}</string></authenticateResult></authenticateResponse>`,
  )
}

function xmlResponse(xml: string): NextResponse {
  return new NextResponse(xml, { status: 200, headers: { 'Content-Type': 'text/xml; charset=utf-8' } })
}

// Before adding the app, QBWC does a plain GET against AppURL just to check
// the TLS cert is valid — unrelated to the real SOAP POST traffic below. A
// 405 on that GET makes QBWC report the (misleading) QBWC1048 "could not
// verify certificate" error, so this has to return 200 to something, not
// reject non-POST requests.
export async function GET(): Promise<NextResponse> {
  return new NextResponse('QBWC SOAP endpoint', { status: 200 })
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const bodyXml = await request.text()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let doc: any
  try {
    doc = parser.parse(bodyXml)
  } catch {
    return new NextResponse('Bad Request', { status: 400 })
  }

  const soapBody = doc?.Envelope?.Body
  const opName = soapBody ? Object.keys(soapBody).find((k) => k !== '@_') : undefined
  if (!soapBody || !opName) return new NextResponse('Bad Request', { status: 400 })
  const params = soapBody[opName] ?? {}

  const db = getAdminClient()

  switch (opName) {
    case 'serverVersion':
      return xmlResponse(simpleResult('serverVersion', 'serverVersionResult', '1.0'))
    case 'clientVersion':
      // Empty string accepts any client version.
      return xmlResponse(simpleResult('clientVersion', 'clientVersionResult', ''))
    case 'authenticate':
      return xmlResponse(await handleAuthenticate(db, params))
    case 'sendRequestXML':
      return xmlResponse(await handleSendRequestXML(db, params))
    case 'receiveResponseXML':
      return xmlResponse(await handleReceiveResponseXML(db, params))
    case 'connectionError':
      return xmlResponse(await handleConnectionError(db, params))
    case 'getLastError':
      return xmlResponse(await handleGetLastError(db, params))
    case 'closeConnection':
      return xmlResponse(await handleCloseConnection(db, params))
    default:
      return new NextResponse('Not Implemented', { status: 501 })
  }
}

// ── Session / link helpers ──────────────────────────────────────────────

type PendingRequestKind =
  | 'customer_query'
  | 'customer_add'
  | 'item_query'
  | 'item_add'
  | 'sales_order_add'
  // Not tied to a single order — pending_order_id/pending_ref stay null;
  // continuation state (the iterator) lives in qb_customer_pull_state
  // instead, since it must survive across separate authenticate() tickets.
  | 'customer_full_query'
  // Same arrangement for the item list — continuation state lives in
  // qb_item_pull_state (migration 0050).
  | 'item_full_query'
  // And for invoice history (lib/qb-invoice-pull.ts, migration 0105).
  | 'invoice_query'
  // QuickBooks' sales rep list, one request (lib/qb-sales-reps.ts, migration 0108).
  | 'sales_rep_query'
  // Unpaid invoices, any age, daily (lib/qb-open-invoice-pull.ts, migration 0123).
  | 'open_invoice_query'

interface QbSession {
  ticket: string
  opened_at: string
  closed_at: string | null
  pending_request_kind: PendingRequestKind | null
  pending_order_id: string | null
  pending_ref: string | null
}

// Closed or expired tickets are treated as unknown. See lib/qbwc-session.ts.
async function getSession(db: Db, ticket: string): Promise<QbSession | null> {
  if (!ticket) return null
  const { data } = await db.from('qb_sessions').select('*').eq('ticket', ticket).maybeSingle()
  const session = data as QbSession | null
  return session && isQbwcSessionLive(session) ? session : null
}

async function setPending(
  db: Db,
  ticket: string,
  kind: PendingRequestKind,
  orderId: string | null,
  ref: string | null,
) {
  await db
    .from('qb_sessions')
    .update({ pending_request_kind: kind, pending_order_id: orderId, pending_ref: ref })
    .eq('ticket', ticket)
}

interface QbCustomerPullState {
  status: 'idle' | 'requested' | 'in_progress' | 'done' | 'error'
  iterator_id: string | null
  pulled_count: number
  requested_at: string | null
}

async function getCustomerPullState(db: Db): Promise<QbCustomerPullState | null> {
  const { data } = await db
    .from('qb_customer_pull_state')
    .select('status, iterator_id, pulled_count, requested_at')
    .eq('id', 1)
    .maybeSingle()
  return data as QbCustomerPullState | null
}

async function updateCustomerPullState(db: Db, patch: Record<string, unknown>) {
  await db
    .from('qb_customer_pull_state')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', 1)
}

// Item pull — same singleton-state shape as the customer pull above, kept as
// its own row and helpers rather than generalised, so one pull can never
// clobber the other's iterator mid-page.
async function getItemPullState(db: Db): Promise<QbCustomerPullState | null> {
  const { data } = await db
    .from('qb_item_pull_state')
    .select('status, iterator_id, pulled_count, requested_at')
    .eq('id', 1)
    .maybeSingle()
  return data as QbCustomerPullState | null
}

async function updateItemPullState(db: Db, patch: Record<string, unknown>) {
  await db
    .from('qb_item_pull_state')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', 1)
}

function buildItemPullRequest(pull: { iterator_id: string | null }): string {
  return pull.iterator_id
    ? buildItemFullQueryRq({ iterator: 'Continue', iteratorID: pull.iterator_id, maxReturned: ITEM_PULL_PAGE_SIZE })
    : buildItemFullQueryRq({ iterator: 'Start', maxReturned: ITEM_PULL_PAGE_SIZE })
}

function buildCustomerPullRequest(pull: { iterator_id: string | null }): string {
  return pull.iterator_id
    ? buildCustomerFullQueryRq({ iterator: 'Continue', iteratorID: pull.iterator_id, maxReturned: CUSTOMER_PULL_PAGE_SIZE })
    : buildCustomerFullQueryRq({ iterator: 'Start', maxReturned: CUSTOMER_PULL_PAGE_SIZE })
}

// A completed full pull is an authoritative snapshot of every customer in
// QuickBooks, so a link still pointing at a ListID absent from it refers to
// a customer that has since been merged or deleted on the QuickBooks side.
// Nothing detects that on its own: sendRequestXML trusts an existing link
// and short-circuits before the directory match ever runs, so the next order
// from that buyer would be addressed to a customer that no longer exists.
// (Seen live 2026-09-08 -- merging a duplicate retired its ListID while the
// link kept pointing at it.) Dropping the row lets the tiered match
// re-resolve the buyer from scratch on their next order.
//
// Only links established BEFORE this pull was requested are eligible: a
// customer auto-created while the pull was mid-iteration may legitimately
// not be in the snapshot yet, and deleting a valid link is worse than
// leaving a stale one -- it re-opens the duplicate-creation risk this whole
// mechanism exists to close.
async function dropLinksRetiredInQuickBooks(db: Db, requestedAt: string | null) {
  const { data: links } = await db
    .from('qb_customer_links')
    .select('email, qb_customer_list_id, qb_customer_full_name, last_synced_at')
  if (!links || links.length === 0) return

  // Look the IDs up in chunks rather than reading the whole directory: a
  // plain select caps at PostgREST's default 1000 rows, and a short read of
  // a ~4.9k-row directory would look exactly like "these are all retired"
  // and delete every valid link past the cap.
  const ids = links.map((l) => l.qb_customer_list_id).filter((id): id is string => Boolean(id))
  const live = new Set<string>()
  for (let i = 0; i < ids.length; i += 500) {
    const { data: found } = await db
      .from('qb_customer_directory')
      .select('qb_customer_list_id')
      .in('qb_customer_list_id', ids.slice(i, i + 500))
    for (const row of found ?? []) live.add(row.qb_customer_list_id)
  }

  for (const link of links) {
    if (!link.qb_customer_list_id || live.has(link.qb_customer_list_id)) continue
    if (requestedAt && link.last_synced_at && link.last_synced_at > requestedAt) continue
    const { error } = await db.from('qb_customer_links').delete().eq('email', link.email)
    if (error) {
      console.error(`[qbwc] failed to drop retired link for ${link.email}:`, error.message)
      continue
    }
    await logAudit({
      action: 'qb_customer_link_retired',
      entity_type: 'qb_customer_link',
      entity_id: link.email,
      entity_label: link.email,
      old_value: `${link.qb_customer_full_name ?? '?'} (${link.qb_customer_list_id})`,
      new_value: 'unlinked — no longer in QuickBooks',
    })
  }
}

async function clearPending(db: Db, ticket: string) {
  await db
    .from('qb_sessions')
    .update({ pending_request_kind: null, pending_order_id: null, pending_ref: null })
    .eq('ticket', ticket)
}

async function markQueueError(db: Db, orderId: string, message: string, responseXml?: string) {
  await db
    .from('qb_sync_queue')
    .update({
      status: 'error',
      error_message: message,
      ...(responseXml ? { qbxml_response: responseXml } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('order_id', orderId)

  // A failed sync means this order never actually made it into QuickBooks --
  // revert the "Converted" mark so it doesn't sit in the admin orders list
  // looking approved when it isn't. Written directly here (not through
  // /admin/api/orders' PATCH) so this can never re-trigger that endpoint's
  // customer status-change email or stock-decrement side effects — only
  // revert if it's still 'converted' (admin may have already moved it
  // elsewhere in the meantime).
  const { data: order } = await db
    .from('order_requests')
    .select('status, reference_code')
    .eq('id', orderId)
    .maybeSingle()
  if (order?.status === 'converted') {
    await db
      .from('order_requests')
      .update({
        status: 'new',
        status_changed_by: 'QuickBooks sync (auto-reverted after failure)',
        status_changed_at: new Date().toISOString(),
      })
      .eq('id', orderId)
    await logAudit({
      action: 'order_qb_sync_failed_reverted',
      entity_type: 'order',
      entity_id: orderId,
      entity_label: order.reference_code,
      old_value: 'converted',
      new_value: 'new',
    })
  }
}

// ── Operation handlers ───────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function handleAuthenticate(db: Db, params: any): Promise<string> {
  const username = String(params.strUserName ?? '')
  const password = String(params.strPassword ?? '')
  const expectedUser = process.env.QBWC_USERNAME
  const expectedPass = process.env.QBWC_PASSWORD

  // Constant-time, and both compared even when the first fails, so timing
  // can't confirm a correct username on its own.
  const userOk = !!expectedUser && safeEqual(username, expectedUser)
  const passOk = !!expectedPass && safeEqual(password, expectedPass)
  if (!userOk || !passOk) {
    return authenticateResult('', 'nvu') // "nvu" = not a valid user, per the QBWC protocol
  }

  const ticket = randomUUID()
  const { error: insertError } = await db.from('qb_sessions').insert({ ticket })
  if (insertError) {
    // Handing QBWC a ticket that doesn't actually exist in qb_sessions would
    // silently break every subsequent call in this conversation (getSession
    // would just return null) — fail the handshake instead so QBWC surfaces
    // a real error rather than polling a dead session.
    console.error('[qbwc] failed to open session:', insertError.message)
    return authenticateResult('', 'nvu')
  }
  // The Web Connector calls in every 15 minutes, around the clock, which GitHub's
  // hourly schedule doesn't manage: run the WordPress show/hide job when the last
  // run is an hour old (lib/woo-visibility-run.ts). After the response, so
  // QuickBooks never waits on it; a failure here can't touch the session.
  after(() => maybeRunWooVisibility(db).catch((e) => console.error('[qbwc] woo-visibility run failed:', e)))
  // Same for an Erply stock sync a webhook left pending (lib/erply-stock-live.ts),
  // so a register sale reaches the catalog within ~15 minutes.
  after(() => runPendingLiveStockSync(db).catch((e) => console.error('[qbwc] pending stock sync failed:', e)))
  return authenticateResult(ticket, '') // '' = use the currently open company file
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function handleSendRequestXML(db: Db, params: any): Promise<string> {
  const ticket = String(params.ticket ?? '')
  const session = await getSession(db, ticket)
  if (!session) return simpleResult('sendRequestXML', 'sendRequestXMLResult', '')

  // A prior query in this same lookup round found no match — send the
  // corresponding Add request instead of re-running the queue/link
  // resolution below (the queue row stays 'pending' throughout this whole
  // lookup phase, so re-entering that logic here would just re-query).
  if (session.pending_request_kind === 'customer_add' && session.pending_order_id) {
    const { data: order } = await db
      .from('order_requests')
      .select('customer_name, customer_company, customer_phone, customer_email')
      .eq('id', session.pending_order_id)
      .single()
    const qbName = (order?.customer_company || order?.customer_name || '').trim()
    return simpleResult(
      'sendRequestXML',
      'sendRequestXMLResult',
      xmlEscape(buildCustomerAddRq(qbName, order?.customer_phone, order?.customer_email)),
    )
  }
  if (session.pending_request_kind === 'item_add' && session.pending_ref) {
    return simpleResult(
      'sendRequestXML',
      'sendRequestXMLResult',
      xmlEscape(buildItemAddRq(session.pending_ref, QB_INCOME_ACCOUNT_NAME)),
    )
  }

  // Continue an admin-triggered full customer-list pull already in progress
  // in this same session (see receiveResponseXML's customer_full_query
  // branch). Runs to completion (across as many sendRequestXML/
  // receiveResponseXML round trips as QuickBooks' iterator needs) before any
  // per-order sync work below, since it's a rare, admin-initiated operation
  // rather than routine traffic.
  if (session.pending_request_kind === 'customer_full_query') {
    const pull = await getCustomerPullState(db)
    if (pull && pull.status === 'in_progress') {
      return simpleResult('sendRequestXML', 'sendRequestXMLResult', xmlEscape(buildCustomerPullRequest(pull)))
    }
    await clearPending(db, ticket)
  } else if (session.pending_request_kind === 'item_full_query') {
    const pull = await getItemPullState(db)
    if (pull && pull.status === 'in_progress') {
      return simpleResult('sendRequestXML', 'sendRequestXMLResult', xmlEscape(buildItemPullRequest(pull)))
    }
    await clearPending(db, ticket)
  } else if (session.pending_request_kind === 'sales_rep_query') {
    await clearPending(db, ticket)
  } else if (session.pending_request_kind === 'invoice_query') {
    const pull = await getInvoicePullState(db)
    if (pull && pull.status === 'in_progress') {
      return simpleResult('sendRequestXML', 'sendRequestXMLResult', xmlEscape(buildInvoicePullRequest(pull)))
    }
    await clearPending(db, ticket)
  } else if (session.pending_request_kind === 'open_invoice_query') {
    const pull = await getOpenInvoicePullState(db)
    if (pull && pull.status === 'in_progress') {
      return simpleResult('sendRequestXML', 'sendRequestXMLResult', xmlEscape(buildOpenInvoicePullRequest(pull)))
    }
    await clearPending(db, ticket)
  } else if (!session.pending_request_kind) {
    // Not mid any other flow — check whether admin has requested a pull.
    // Customers first, then items: if both are requested they run in
    // separate sessions rather than interleaving, since QuickBooks' two
    // iterators would otherwise both be live across the same round trips.
    const pull = await getCustomerPullState(db)
    if (pull && (pull.status === 'requested' || pull.status === 'in_progress')) {
      if (pull.status === 'requested') await updateCustomerPullState(db, { status: 'in_progress' })
      await setPending(db, ticket, 'customer_full_query', null, null)
      return simpleResult('sendRequestXML', 'sendRequestXMLResult', xmlEscape(buildCustomerPullRequest(pull)))
    }
    // Who each Rep code is (QuickBooks' sales rep list): first time, then
    // weekly, or from /admin/customer-reps. One request.
    await autoRequestSalesRepPull(db)
    const repPull = await getSalesRepPullState(db)
    if (repPull && (repPull.status === 'requested' || repPull.status === 'in_progress')) {
      await updateSalesRepPullState(db, { status: 'in_progress' })
      await setPending(db, ticket, 'sales_rep_query', null, null)
      return simpleResult('sendRequestXML', 'sendRequestXMLResult', xmlEscape(buildSalesRepPullRequest()))
    }
    // Invoice history ("customers gone quiet"): requested from
    // /admin/quickbooks/customers, or by itself once a week.
    await autoRequestInvoicePull(db)
    const invoicePull = await getInvoicePullState(db)
    if (invoicePull && (invoicePull.status === 'requested' || invoicePull.status === 'in_progress')) {
      if (invoicePull.status === 'requested') await updateInvoicePullState(db, { status: 'in_progress' })
      await setPending(db, ticket, 'invoice_query', null, null)
      return simpleResult('sendRequestXML', 'sendRequestXMLResult', xmlEscape(buildInvoicePullRequest(invoicePull)))
    }
    // Unpaid invoices, any age, once a day: what customers owe, current within
    // a day (docs/CUSTOMER-INVOICES-PLAN.md). Null before migration 0123.
    await autoRequestOpenInvoicePull(db)
    const openPull = await getOpenInvoicePullState(db)
    if (openPull && (openPull.status === 'requested' || openPull.status === 'in_progress')) {
      if (openPull.status === 'requested') await updateOpenInvoicePullState(db, { status: 'in_progress' })
      await setPending(db, ticket, 'open_invoice_query', null, null)
      return simpleResult('sendRequestXML', 'sendRequestXMLResult', xmlEscape(buildOpenInvoicePullRequest(openPull)))
    }
    // Once a day the item pull requests itself (lib/qb-change-capture.ts), so
    // QuickBooks price/description changes reach /admin/quickbooks-changes
    // without anyone pressing the pull button.
    await autoRequestItemPull(db).catch((e) => console.error('[qbwc] daily item pull request failed:', e))
    const itemPull = await getItemPullState(db)
    if (itemPull && (itemPull.status === 'requested' || itemPull.status === 'in_progress')) {
      if (itemPull.status === 'requested') await updateItemPullState(db, { status: 'in_progress' })
      await setPending(db, ticket, 'item_full_query', null, null)
      return simpleResult('sendRequestXML', 'sendRequestXMLResult', xmlEscape(buildItemPullRequest(itemPull)))
    }
  }

  const { data: queueRow } = await db
    .from('qb_sync_queue')
    .select('id, order_id, skip_fuzzy_match')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  // Empty string signals "no more requests" — QBWC ends the session here.
  if (!queueRow) return simpleResult('sendRequestXML', 'sendRequestXMLResult', '')

  const { data: order, error: orderError } = await db
    .from('order_requests')
    .select('id, reference_code, customer_name, customer_company, customer_email, po_number, notes, promo_code, promo_discount_cents, tax_state, tax_rate_percent, tax_estimate_cents, tax_exempt_reason, ship_address1, ship_address2, ship_city, ship_state, ship_zip, ship_country')
    .eq('id', queueRow.order_id)
    .single()
  const { data: items, error: itemsError } = await db
    .from('order_items')
    .select('sku, name, qty, line_total_cents')
    .eq('order_id', queueRow.order_id)

  if (!order || !items || items.length === 0) {
    // Distinguish a real DB/query error (transient, worth a distinct
    // message so it's not confused with a genuine data-integrity gap) from
    // an order that legitimately has no items — either way, error this row
    // out rather than looping on it every poll; the next poll picks the
    // next row.
    const message = orderError || itemsError
      ? `Lookup failed: ${orderError?.message || itemsError?.message}`
      : 'Order or its line items were not found at sync time'
    await markQueueError(db, queueRow.order_id, message)
    return simpleResult('sendRequestXML', 'sendRequestXMLResult', '')
  }

  const qbName = (order.customer_company || order.customer_name || '').trim()

  const { data: existingLink } = await db
    .from('qb_customer_links')
    .select('qb_customer_list_id')
    .ilike('email', ilikeExact(order.customer_email))
    .maybeSingle()

  let qbCustomerListId = existingLink?.qb_customer_list_id ?? null

  if (!qbCustomerListId && !queueRow.skip_fuzzy_match) {
    // Check the QuickBooks customer list already pulled locally (migration
    // 0035) before ever hitting QuickBooks' own name-only CustomerQueryRq —
    // catches "this customer already exists, just spelled/spaced
    // differently" up front instead of creating a duplicate (see
    // migration 0043). 'email'/'name' tiers are exact AND unique, so safe to
    // auto-link; 'fuzzy' (a near-miss) and 'ambiguous' (several customers
    // share that email or name — see migration 0044) are both held for admin
    // review instead (app/admin/api/qbwc/sync-errors).
    const { data: matchRow } = await db
      .rpc('qb_match_customer', { p_email: order.customer_email, p_name: qbName })
      .maybeSingle()
    const match = matchRow as {
      tier: 'email' | 'name' | 'fuzzy' | 'ambiguous'
      qb_customer_list_id: string
      matched_name: string
      score: number
      candidate_count: number
    } | null

    if (match?.tier === 'email' || match?.tier === 'name') {
      await db.from('qb_customer_links').upsert({
        email: order.customer_email.trim().toLowerCase(),
        qb_customer_list_id: match.qb_customer_list_id,
        qb_customer_full_name: match.matched_name,
        last_synced_at: new Date().toISOString(),
        last_sync_source: 'directory_match',
      })
      qbCustomerListId = match.qb_customer_list_id
    } else if (match?.tier === 'fuzzy' || match?.tier === 'ambiguous') {
      await db
        .from('qb_sync_queue')
        .update({
          status: 'needs_review',
          match_candidate_qb_list_id: match.qb_customer_list_id,
          match_candidate_name: match.matched_name,
          match_candidate_score: match.tier === 'fuzzy' ? match.score : null,
          match_candidate_count: match.tier === 'ambiguous' ? match.candidate_count : null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', queueRow.id)
      return simpleResult('sendRequestXML', 'sendRequestXMLResult', '')
    }
  }

  if (!qbCustomerListId) {
    await setPending(db, ticket, 'customer_query', order.id, order.customer_email)
    return simpleResult('sendRequestXML', 'sendRequestXMLResult', xmlEscape(buildCustomerQueryRq(qbName)))
  }

  const itemLinks = new Map<string, string>()
  for (const item of items) {
    const { data: link } = await db
      .from('qb_item_links')
      .select('qb_item_list_id')
      .eq('sku', item.sku)
      .maybeSingle()
    if (!link?.qb_item_list_id) {
      await setPending(db, ticket, 'item_query', order.id, item.sku)
      return simpleResult('sendRequestXML', 'sendRequestXMLResult', xmlEscape(buildItemQueryRq(item.sku)))
    }
    itemLinks.set(item.sku, link.qb_item_list_id)
  }

  // Every link resolved — build and send the real SalesOrderAdd. Some items
  // have QuickBooks' own Advanced Unit of Measure configured (seen live on
  // main, not the temp file it was originally tested against) -- QuickBooks
  // silently substitutes its own on-file rate for those, ignoring whatever
  // <Rate> we send. Rather than fight that, the actual charged price is
  // appended to the line Desc so it stays visible on the document even when
  // QuickBooks' own Rate/Amount differ from it.
  //
  // A case-break line (full cases at the case price, extras at the piece
  // price) doesn't divide into one exact rate, so it goes as two lines
  // (lib/qb-order-lines.ts); every other line is one line, as before.
  const { data: caseRows } = await db
    .from('products')
    .select('sku, case_price_cents')
    .in('sku', [...new Set(items.map((i) => i.sku))])
  const caseBySku = new Map((caseRows ?? []).map((p) => [p.sku as string, p as { case_price_cents: number | null }]))
  const lines: SalesOrderLine[] = items.flatMap((item) =>
    qbLineParts(item, caseBySku.get(item.sku) ?? null).map((part) => ({
      qbItemListId: itemLinks.get(item.sku)!,
      desc: `${item.name} (${part.note})`,
      qty: part.qty,
      rateCents: part.rateCents,
    })),
  )
  const xml = buildSalesOrderAddRq({
    qbCustomerListId,
    // Promo line (0064) so whoever keys the order sees why line rates are lower.
    // Tax line (0066) is the app's ESTIMATE, as memo text only: QuickBooks
    // applies its own tax to the sales order, so no tax item is ever sent.
    memo: [
      order.reference_code,
      order.promo_code ? `Promo ${order.promo_code} (-$${((order.promo_discount_cents ?? 0) / 100).toFixed(2)})` : null,
      taxMemoLine(order),
      order.notes || null,
    ]
      .filter(Boolean)
      .join('\n'),
    poNumber: order.po_number || fallbackPoNumber(order.reference_code),
    shipAddress: order.ship_address1
      ? {
          addr1: order.ship_address1,
          addr2: order.ship_address2,
          city: order.ship_city ?? '',
          state: order.ship_state ?? '',
          zip: order.ship_zip ?? '',
          country: order.ship_country,
        }
      : null,
    lines,
  })

  await db
    .from('qb_sync_queue')
    .update({ status: 'sent', qbxml_request: xml, attempt_count: 1, last_attempt_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('id', queueRow.id)
  await setPending(db, ticket, 'sales_order_add', order.id, queueRow.id)

  return simpleResult('sendRequestXML', 'sendRequestXMLResult', xmlEscape(xml))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function handleReceiveResponseXML(db: Db, params: any): Promise<string> {
  const ticket = String(params.ticket ?? '')
  const responseXml = String(params.response ?? '')
  const session = await getSession(db, ticket)

  // Set false only when transitioning into an Add state — that leaves the
  // session's pending_order_id/pending_ref in place so the next
  // sendRequestXML call (see the short-circuit above) knows what to add.
  let shouldClearPending = true

  if (session?.pending_request_kind === 'customer_query' && session.pending_order_id && session.pending_ref) {
    const result = parseCustomerQueryRs(responseXml)
    if (result.status.ok && result.listId) {
      await db.from('qb_customer_links').upsert({
        email: session.pending_ref,
        qb_customer_list_id: result.listId,
        qb_customer_full_name: result.fullName ?? null,
        last_synced_at: new Date().toISOString(),
        last_sync_source: 'qbwc_pull',
      })
    } else if (isNotFoundStatus(result.status)) {
      await setPending(db, ticket, 'customer_add', session.pending_order_id, session.pending_ref)
      shouldClearPending = false
    } else {
      await markQueueError(db, session.pending_order_id, `Customer lookup failed: ${result.status.message || 'no match in QuickBooks'}`, responseXml)
    }
  } else if (session?.pending_request_kind === 'customer_add' && session.pending_order_id && session.pending_ref) {
    const result = parseCustomerAddRs(responseXml)
    if (result.status.ok && result.listId) {
      await db.from('qb_customer_links').upsert({
        email: session.pending_ref,
        qb_customer_list_id: result.listId,
        qb_customer_full_name: result.fullName ?? null,
        last_synced_at: new Date().toISOString(),
        last_sync_source: 'qbwc_pull',
      })
    } else {
      await markQueueError(db, session.pending_order_id, `Customer creation failed: ${result.status.message || 'unknown error'}`, responseXml)
    }
  } else if (session?.pending_request_kind === 'item_query' && session.pending_order_id && session.pending_ref) {
    const result = parseItemQueryRs(responseXml)
    if (result.status.ok && result.listId) {
      await db.from('qb_item_links').upsert({
        sku: session.pending_ref,
        qb_item_list_id: result.listId,
        qb_item_full_name: result.fullName ?? null,
        last_synced_at: new Date().toISOString(),
        last_sync_source: 'qbwc_pull',
      })
    } else if (isNotFoundStatus(result.status)) {
      await setPending(db, ticket, 'item_add', session.pending_order_id, session.pending_ref)
      shouldClearPending = false
    } else {
      await markQueueError(db, session.pending_order_id, `Item lookup failed for SKU ${session.pending_ref}: ${result.status.message || 'no match in QuickBooks'}`, responseXml)
    }
  } else if (session?.pending_request_kind === 'item_add' && session.pending_order_id && session.pending_ref) {
    const result = parseItemAddRs(responseXml)
    if (result.status.ok && result.listId) {
      await db.from('qb_item_links').upsert({
        sku: session.pending_ref,
        qb_item_list_id: result.listId,
        qb_item_full_name: result.fullName ?? null,
        last_synced_at: new Date().toISOString(),
        last_sync_source: 'qbwc_pull',
      })
    } else {
      await markQueueError(db, session.pending_order_id, `Item creation failed for SKU ${session.pending_ref}: ${result.status.message || 'unknown error'}`, responseXml)
    }
  } else if (session?.pending_request_kind === 'sales_order_add' && session.pending_order_id) {
    const result = parseSalesOrderAddRs(responseXml)
    if (result.status.ok) {
      await db
        .from('qb_sync_queue')
        .update({ status: 'acked', qbxml_response: responseXml, updated_at: new Date().toISOString() })
        .eq('order_id', session.pending_order_id)
      await db
        .from('order_requests')
        .update({ entered_in_qb: true, entered_in_qb_at: new Date().toISOString() })
        .eq('id', session.pending_order_id)
    } else {
      await markQueueError(db, session.pending_order_id, result.status.message || 'SalesOrderAdd failed', responseXml)
    }
  } else if (session?.pending_request_kind === 'customer_full_query') {
    const result = parseCustomerFullQueryRs(responseXml)
    const pull = await getCustomerPullState(db)
    const pulledSoFar = (pull?.pulled_count ?? 0) + result.customers.length
    if (!result.status.ok) {
      await updateCustomerPullState(db, { status: 'error', error_message: result.status.message || 'Customer pull failed' })
    } else {
      if (result.customers.length > 0) {
        // Includes each customer's QuickBooks Rep (migration 0101); falls back
        // to the original columns when that migration isn't applied yet.
        const { error: dirError } = await upsertCustomerDirectoryPage(db, result.customers)
        if (dirError) console.error('[qbwc] customer directory upsert failed:', dirError.message)
      }
      if (result.iteratorId && (result.remainingCount ?? 0) > 0) {
        // More pages remain — stay in customer_full_query so the next
        // sendRequestXML (still in this same session) continues the iterator.
        await updateCustomerPullState(db, { status: 'in_progress', iterator_id: result.iteratorId, pulled_count: pulledSoFar })
        shouldClearPending = false
      } else {
        await updateCustomerPullState(db, {
          status: 'done',
          iterator_id: null,
          pulled_count: pulledSoFar,
          completed_at: new Date().toISOString(),
        })
        // Only on a clean finish -- a partial/errored pull leaves an
        // incomplete snapshot, against which every unpulled customer would
        // look retired.
        await dropLinksRetiredInQuickBooks(db, pull?.requested_at ?? null)
      }
    }
  } else if (session?.pending_request_kind === 'item_full_query') {
    const result = parseItemFullQueryRs(responseXml)
    const pull = await getItemPullState(db)
    const pulledSoFar = (pull?.pulled_count ?? 0) + result.items.length
    let storeFailed: string | null = null
    if (!result.status.ok) {
      await updateItemPullState(db, { status: 'error', error_message: result.status.message || 'Item pull failed' })
    } else {
      if (result.items.length > 0) {
        // De-duplicate by list id before upserting. Postgres rejects a whole
        // ON CONFLICT batch with 21000 ("cannot affect row a second time") if
        // the payload names the same key twice, and it takes every other row
        // in that batch down with it -- one repeated item silently loses the
        // entire page. Last occurrence wins; they are the same item.
        // The barcode column (0119) on EVERY row or none: one upsert sends one
        // column list, so a key on only some rows would blank the others.
        const withBarcode = await itemDirectoryHasBarcode(db)
        // Same rule for time_created (0120).
        const withTimeCreated = await itemDirectoryHasTimeCreated(db)
        const byListId = new Map<string, Record<string, unknown>>()
        for (const i of result.items) {
          byListId.set(i.listId, {
            qb_item_list_id: i.listId,
            full_name: i.fullName,
            sku: i.sku,
            sales_desc: i.salesDesc ?? null,
            item_type: i.itemType ?? null,
            sales_price: i.salesPrice ?? null,
            is_active: i.isActive ?? null,
            ...(withBarcode ? { barcode: i.barcode ?? null } : {}),
            ...(withTimeCreated ? { time_created: i.timeCreated ?? null } : {}),
            pulled_at: new Date().toISOString(),
          })
        }

        // Record what changed BEFORE the upsert overwrites the old values
        // (/admin/quickbooks-changes). A failure here never stops the pull.
        try {
          await recordQbChanges(db, result.items)
        } catch (e) {
          console.error('[qbwc] QuickBooks change capture failed:', e)
          await db.from('audit_log').insert({
            action: 'qb_change_capture_failed', entity_type: 'qb_item_pull', entity_id: '1', entity_label: 'item pull',
            new_value: String(e instanceof Error ? e.message : e).slice(0, 500), performed_by: 'qbwc',
          })
        }

        const { error: upsertError } = await db
          .from('qb_item_directory')
          .upsert([...byListId.values()])

        // Never let a failed write look like a successful pull. This error
        // was unchecked, and pulled_count is built from result.items.length
        // -- what QuickBooks SENT, not what was stored -- so a failed upsert
        // left status 'done' against a directory missing those rows, with
        // nothing anywhere to say so. No evidence it has ever fired; found by
        // reading the code while investigating a different question.
        if (upsertError) {
          console.error('[qbwc] item directory upsert failed:', upsertError)
          storeFailed = `Stored 0 of ${byListId.size} items: ${upsertError.message}`
        }
      }
      if (storeFailed) {
        // Stop the pull rather than paging on. Continuing would keep marking
        // progress against a snapshot that is not being written, and the
        // 'done' branch below would overwrite this error with success.
        await updateItemPullState(db, { status: 'error', iterator_id: null, error_message: storeFailed })
      } else if (result.iteratorId && (result.remainingCount ?? 0) > 0) {
        // Leaving pending set is what keeps the session alive for the next
        // page — see the progress note at the end of this function.
        await updateItemPullState(db, { status: 'in_progress', iterator_id: result.iteratorId, pulled_count: pulledSoFar })
        shouldClearPending = false
      } else {
        await updateItemPullState(db, {
          status: 'done',
          iterator_id: null,
          pulled_count: pulledSoFar,
          completed_at: new Date().toISOString(),
        })
      }
    }
  } else if (session?.pending_request_kind === 'sales_rep_query') {
    const result = parseSalesRepQueryRs(responseXml)
    if (!result.status.ok) {
      await updateSalesRepPullState(db, { status: 'error', error_message: result.status.message || 'Sales rep pull failed' })
    } else {
      const storeFailed = await storeSalesReps(db, result.reps)
      await updateSalesRepPullState(db, storeFailed ? { status: 'error', error_message: storeFailed } : { status: 'done', completed_at: new Date().toISOString() })
    }
  } else if (session?.pending_request_kind === 'invoice_query') {
    const pull = await getInvoicePullState(db)
    const withLines = !!pull?.with_lines
    const withDetails = !!pull?.with_details
    const result = parseInvoicePullRs(responseXml, { withDetails })
    const pulledSoFar = (pull?.pulled_count ?? 0) + result.invoices.length
    const pulledAt = new Date().toISOString()
    if (!result.status.ok) {
      if (withDetails) {
        // A page that asked for the invoice details failed (migration 0122):
        // start over without them; lines and headers still arrive.
        await restartWithoutDetails(db, `QuickBooks: ${result.status.message || `status ${result.status.code}`}`)
      } else if (withLines) {
        // A page that asked for lines failed (migration 0111): start over
        // without them, so the invoice headers ("gone quiet") still arrive.
        await restartWithoutLines(db, `QuickBooks: ${result.status.message || `status ${result.status.code}`}`)
      } else {
        await updateInvoicePullState(db, { status: 'error', iterator_id: null, error_message: result.status.message || 'Invoice pull failed' })
      }
    } else {
      // Never let a failed write look like a successful pull (same rule as the item pull).
      const storeFailed = await storeInvoicePage(db, result.invoices, pulledAt, withDetails)
      const linesFailed = !storeFailed && withLines ? await storeInvoiceLines(db, result.invoices, pulledAt) : null
      if (storeFailed && withDetails) {
        await restartWithoutDetails(db, storeFailed)
      } else if (storeFailed) {
        await updateInvoicePullState(db, { status: 'error', iterator_id: null, error_message: storeFailed })
      } else if (linesFailed) {
        await restartWithoutLines(db, linesFailed)
      } else if (result.iteratorId && (result.remainingCount ?? 0) > 0) {
        await updateInvoicePullState(db, { status: 'in_progress', iterator_id: result.iteratorId, pulled_count: pulledSoFar })
        shouldClearPending = false
      } else {
        await updateInvoicePullState(db, { status: 'done', iterator_id: null, pulled_count: pulledSoFar, completed_at: new Date().toISOString() })
        await dropInvoicesNotSeen(db, pull?.requested_at ?? null)
        if (withLines) await dropInvoiceLinesNotSeen(db, pull?.requested_at ?? null)
      }
    }
  } else if (session?.pending_request_kind === 'open_invoice_query') {
    const result = parseInvoicePullRs(responseXml, { withDetails: true })
    const pull = await getOpenInvoicePullState(db)
    const pulledSoFar = (pull?.pulled_count ?? 0) + result.invoices.length
    if (!result.status.ok) {
      await updateOpenInvoicePullState(db, { status: 'error', iterator_id: null, error_message: result.status.message || 'Open invoice pull failed' })
    } else {
      const storeFailed = await storeInvoicePage(db, result.invoices, new Date().toISOString(), true)
      if (storeFailed) {
        await updateOpenInvoicePullState(db, { status: 'error', iterator_id: null, error_message: storeFailed })
      } else if (result.iteratorId && (result.remainingCount ?? 0) > 0) {
        await updateOpenInvoicePullState(db, { status: 'in_progress', iterator_id: result.iteratorId, pulled_count: pulledSoFar })
        shouldClearPending = false
      } else {
        // Complete: still-unpaid invoices QuickBooks didn't return were paid.
        const paid = await markPaidNotSeen(db, pull?.requested_at ?? null)
        await updateOpenInvoicePullState(db, { status: 'done', iterator_id: null, pulled_count: pulledSoFar, completed_at: new Date().toISOString() })
        if (paid) await db.from('audit_log').insert({ action: 'qb_open_invoices_marked_paid', entity_type: 'qb_invoice_pull', entity_id: '1', entity_label: 'open invoices', new_value: `${paid} invoice(s) paid since the last pull`, performed_by: 'qbwc' })
      }
    }
  }

  if (session && shouldClearPending) await clearPending(db, ticket)

  // This is NOT just a UI hint: QBWC treats 100 as "this conversation is
  // finished" and calls closeConnection instead of sendRequestXML again.
  // That matters because a full customer pull spans many iterator pages and
  // QuickBooks' iteratorID is only valid inside the session that created it
  // -- reporting 100 mid-pull ends the session and strands the iterator, so
  // the next poll dies with 'The iteratorID "{...}" is not valid.' (seen live
  // 2026-09-08: a pull stopped after one 94-row page because the order queue
  // happened to be empty; earlier pulls only survived because pending orders
  // coincidentally held this under 100 for all ~48 pages).
  //
  // !shouldClearPending is precisely "this session deliberately left work
  // mid-flight" -- the pull's next page, or a query->add transition -- so it
  // is the honest signal for "don't hang up yet".
  const { count: pendingCount } = await db
    .from('qb_sync_queue')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending')
  const moreWorkThisSession = session != null && !shouldClearPending
  return simpleResult('receiveResponseXML', 'receiveResponseXMLResult', pendingCount || moreWorkThisSession ? '50' : '100')
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function handleConnectionError(db: Db, params: any): Promise<string> {
  const ticket = String(params.ticket ?? '')
  const session = await getSession(db, ticket)
  if (session?.pending_order_id) {
    const detail = String(params.message ?? params.hresult ?? 'unknown')
    await markQueueError(db, session.pending_order_id, `QBWC connection error: ${detail}`)
  }
  // "done" aborts this session gracefully rather than retrying a different company file.
  return simpleResult('connectionError', 'connectionErrorResult', 'done')
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function handleGetLastError(db: Db, params: any): Promise<string> {
  // QBWC sends its ticket here too. Without a live session, anyone could read
  // the newest qb_sync_queue error, which can name customers and orders.
  const session = await getSession(db, String(params.ticket ?? ''))
  if (!session) return simpleResult('getLastError', 'getLastErrorResult', '')

  const { data, error } = await db
    .from('qb_sync_queue')
    .select('error_message')
    .eq('status', 'error')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) console.error('[qbwc] getLastError query failed:', error.message)
  return simpleResult('getLastError', 'getLastErrorResult', xmlEscape(data?.error_message ?? ''))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function handleCloseConnection(db: Db, params: any): Promise<string> {
  const ticket = String(params.ticket ?? '')
  await db.from('qb_sessions').update({ closed_at: new Date().toISOString() }).eq('ticket', ticket)
  return simpleResult('closeConnection', 'closeConnectionResult', 'OK')
}
