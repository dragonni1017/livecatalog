// QuickBooks invoice history pull (migration 0105): the database side of the
// Web Connector's invoice_query (app/api/qbwc/route.ts). The last 12 months
// of invoice headers land in qb_invoices; lib/customer-activity.ts turns them
// into "last invoice" / "gone quiet" for reps. Since migration 0111 it also
// brings the invoice lines (qb_invoice_lines) for "Usually buys"; a pull that
// fails while asking for lines restarts without them (restartWithoutLines).
import { buildInvoicePullRq, type QbInvoiceHeader } from '@/lib/qbxml'
import { shouldAutoRequestItemPull } from '@/lib/qb-changes'
import { skuFromFullName } from '@/lib/usually-buys'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export const INVOICE_PULL_PAGE_SIZE = 100
// Smaller pages while lines come too (each invoice carries its lines).
export const INVOICE_PULL_PAGE_SIZE_WITH_LINES = 50
export const INVOICE_WINDOW_DAYS = 365
/** The pull requests itself when the last one is this old (lib/qb-changes.ts rule). */
export const INVOICE_PULL_EVERY_HOURS = 24 * 7

export interface InvoicePullState {
  status: 'idle' | 'requested' | 'in_progress' | 'done' | 'error'
  iterator_id: string | null
  pulled_count: number
  from_date: string | null
  requested_at: string | null
  completed_at?: string | null
  error_message?: string | null
  /** Migration 0111: this pull also asks for line items. false before 0111. */
  with_lines?: boolean
  lines_error?: string | null
}

const isMissing = (e: { code?: string } | null | undefined) => !!e && (e.code === 'PGRST205' || e.code === '42P01')

/** null before migration 0105 (or on any read error): the pull just doesn't run. */
export async function getInvoicePullState(db: Db): Promise<InvoicePullState | null> {
  const base = 'status, iterator_id, pulled_count, from_date, requested_at, completed_at, error_message'
  const { data, error } = await db.from('qb_invoice_pull_state').select(`${base}, with_lines, lines_error`).eq('id', 1).maybeSingle()
  if (!error) return data as InvoicePullState | null
  // Before migration 0111 the line columns don't exist: headers only, as before.
  const old = await db.from('qb_invoice_pull_state').select(base).eq('id', 1).maybeSingle()
  if (old.error || !old.data) return null
  return { ...(old.data as InvoicePullState), with_lines: false }
}

export async function updateInvoicePullState(db: Db, patch: Record<string, unknown>) {
  await db.from('qb_invoice_pull_state').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', 1)
}

/** yyyy-mm-dd, INVOICE_WINDOW_DAYS before `now`. */
export function windowStart(now = new Date()): string {
  return new Date(now.getTime() - INVOICE_WINDOW_DAYS * 864e5).toISOString().slice(0, 10)
}

export function buildInvoicePullRequest(state: Pick<InvoicePullState, 'iterator_id' | 'from_date' | 'with_lines'>): string {
  const fromDate = state.from_date ?? windowStart()
  const withLines = !!state.with_lines
  const maxReturned = withLines ? INVOICE_PULL_PAGE_SIZE_WITH_LINES : INVOICE_PULL_PAGE_SIZE
  return state.iterator_id
    ? buildInvoicePullRq({ iterator: 'Continue', iteratorID: state.iterator_id, maxReturned, fromDate, withLines })
    : buildInvoicePullRq({ iterator: 'Start', maxReturned, fromDate, withLines })
}

/** Fresh pull of the last 12 months. Refused while one is running. */
export async function requestInvoicePull(db: Db, opts: { by: string; now?: Date }): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const now = opts.now ?? new Date()
  const at = now.toISOString()
  const patch = { status: 'requested', iterator_id: null, pulled_count: 0, error_message: null, from_date: windowStart(now), requested_at: at, completed_at: null, updated_at: at }
  const claim = (p: Record<string, unknown>) =>
    db.from('qb_invoice_pull_state').update(p).eq('id', 1).not('status', 'in', '("requested","in_progress")').select('id')
  // Every new pull tries lines again (migration 0111). Before 0111 those
  // columns don't exist (PGRST204), so it asks for headers only, as before.
  let { data, error } = await claim({ ...patch, with_lines: true, lines_error: null })
  if (error?.code === 'PGRST204' || error?.code === '42703') ({ data, error } = await claim(patch))
  if (isMissing(error)) return { ok: false, status: 503, error: 'Run migration 0105_qb_invoices.sql in the Supabase SQL editor first.' }
  if (error) throw new Error(error.message)
  if (!data?.length) return { ok: false, status: 409, error: 'An invoice pull is already waiting or running.' }
  await db.from('audit_log').insert({ action: 'qb_invoice_pull_requested', entity_type: 'qb_invoice_pull', entity_id: '1', entity_label: opts.by === 'qbwc weekly invoice pull' ? 'weekly' : 'manual', new_value: 'requested', performed_by: opts.by })
  return { ok: true }
}

/** Weekly, like the daily item pull. Off with QB_INVOICE_PULL_WEEKLY=off. Never throws. */
export async function autoRequestInvoicePull(db: Db, now = new Date()): Promise<boolean> {
  try {
    if (process.env.QB_INVOICE_PULL_WEEKLY === 'off') return false
    const state = await getInvoicePullState(db)
    const s = state ? { status: state.status, requested_at: state.requested_at, completed_at: state.completed_at ?? null } : null
    if (!shouldAutoRequestItemPull(s, now, INVOICE_PULL_EVERY_HOURS)) return false
    const r = await requestInvoicePull(db, { by: 'qbwc weekly invoice pull', now })
    return r.ok
  } catch {
    return false
  }
}

/**
 * For the admin panel: invoice line count and whether the last pull got
 * lines. lineCount is null before migration 0111.
 */
export async function invoiceLinesStatus(db: Db): Promise<{ lineCount: number | null; withLines: boolean; linesError: string | null }> {
  const state = await getInvoicePullState(db)
  // Not head:true: a HEAD request hides a missing table as count null, error null (CLAUDE.md).
  const { count, error } = await db.from('qb_invoice_lines').select('txn_id', { count: 'exact' }).limit(1)
  return { lineCount: error ? null : (count ?? 0), withLines: !!state?.with_lines, linesError: state?.lines_error ?? null }
}

/**
 * A pull that failed while asking for lines starts over without them, so the
 * invoice headers still arrive. Its iterator belonged to the old query, so
 * it's dropped; the session picks the restart up on its next turn.
 */
export async function restartWithoutLines(db: Db, reason: string, now = new Date()): Promise<void> {
  const at = now.toISOString()
  await updateInvoicePullState(db, {
    status: 'requested', iterator_id: null, pulled_count: 0, error_message: null,
    with_lines: false, lines_error: reason.slice(0, 500), requested_at: at, completed_at: null,
  })
  await db.from('audit_log').insert({ action: 'qb_invoice_pull_lines_dropped', entity_type: 'qb_invoice_pull', entity_id: '1', entity_label: 'restarted without lines', new_value: reason.slice(0, 500), performed_by: 'qbwc' })
}

/**
 * One page's lines into qb_invoice_lines (migration 0111). Every row carries
 * every key (bulk-upsert rule). Returns an error message, or null.
 */
export async function storeInvoiceLines(db: Db, invoices: QbInvoiceHeader[], pulledAt: string): Promise<string | null> {
  // Keyed by invoice + line, so an invoice listed twice in a page can't put
  // the same key in one upsert twice (Postgres refuses that).
  const byKey = new Map<string, Record<string, unknown>>()
  for (const i of invoices) {
    for (const l of i.lines ?? []) {
      byKey.set(`${i.txnId}#${l.lineNo}`, {
        txn_id: i.txnId,
        line_no: l.lineNo,
        customer_list_id: i.customerListId,
        txn_date: i.txnDate,
        item_list_id: l.itemListId ?? null,
        item_full_name: l.itemFullName ?? null,
        sku: skuFromFullName(l.itemFullName),
        qty: l.qty ?? null,
        amount_cents: l.amountCents ?? null,
        pulled_at: pulledAt,
      })
    }
  }
  const rows = [...byKey.values()]
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from('qb_invoice_lines').upsert(rows.slice(i, i + 500))
    if (error) return `Stored invoice lines failed: ${error.message}`
  }
  return null
}

/** One page into qb_invoices. Every row carries every key (bulk-upsert rule); de-duplicated by TxnID. */
export async function storeInvoicePage(db: Db, invoices: QbInvoiceHeader[], pulledAt = new Date().toISOString()): Promise<string | null> {
  if (!invoices.length) return null
  const byTxn = new Map<string, Record<string, unknown>>()
  for (const i of invoices) {
    byTxn.set(i.txnId, {
      txn_id: i.txnId,
      customer_list_id: i.customerListId,
      customer_name: i.customerName ?? null,
      txn_date: i.txnDate,
      subtotal_cents: i.subtotalCents ?? null,
      pulled_at: pulledAt,
    })
  }
  const { error } = await db.from('qb_invoices').upsert([...byTxn.values()])
  return error ? `Stored 0 of ${byTxn.size} invoices: ${error.message}` : null
}

/**
 * After a clean finish: drop invoices this pull didn't see again (voided or
 * deleted in QuickBooks, or now older than the window). Only on a clean
 * finish: after a failed pull, "not seen" means nothing.
 */
export async function dropInvoicesNotSeen(db: Db, requestedAt: string | null): Promise<void> {
  if (!requestedAt) return
  const { error } = await db.from('qb_invoices').delete().lt('pulled_at', requestedAt)
  if (error) console.error('[qbwc] dropping old invoices failed:', error.message)
}

/**
 * After a clean finish WITH lines: drop lines this pull didn't see again
 * (voided invoices, lines taken off an invoice, the window moving on). A
 * headers-only pull leaves the lines alone: seeing none says nothing about them.
 */
export async function dropInvoiceLinesNotSeen(db: Db, requestedAt: string | null): Promise<void> {
  if (!requestedAt) return
  const { error } = await db.from('qb_invoice_lines').delete().lt('pulled_at', requestedAt)
  if (error && !isMissing(error)) console.error('[qbwc] dropping old invoice lines failed:', error.message)
}
