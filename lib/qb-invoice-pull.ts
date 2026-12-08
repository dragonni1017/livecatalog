// QuickBooks invoice history pull (migration 0105): the database side of the
// Web Connector's invoice_query (app/api/qbwc/route.ts). The last 12 months
// of invoice headers land in qb_invoices; lib/customer-activity.ts turns them
// into "last invoice" / "gone quiet" for reps.
import { buildInvoicePullRq, type QbInvoiceHeader } from '@/lib/qbxml'
import { shouldAutoRequestItemPull } from '@/lib/qb-changes'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export const INVOICE_PULL_PAGE_SIZE = 100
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
}

const isMissing = (e: { code?: string } | null | undefined) => !!e && (e.code === 'PGRST205' || e.code === '42P01')

/** null before migration 0105 (or on any read error): the pull just doesn't run. */
export async function getInvoicePullState(db: Db): Promise<InvoicePullState | null> {
  const { data, error } = await db
    .from('qb_invoice_pull_state')
    .select('status, iterator_id, pulled_count, from_date, requested_at, completed_at, error_message')
    .eq('id', 1)
    .maybeSingle()
  if (error) return null
  return data as InvoicePullState | null
}

export async function updateInvoicePullState(db: Db, patch: Record<string, unknown>) {
  await db.from('qb_invoice_pull_state').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', 1)
}

/** yyyy-mm-dd, INVOICE_WINDOW_DAYS before `now`. */
export function windowStart(now = new Date()): string {
  return new Date(now.getTime() - INVOICE_WINDOW_DAYS * 864e5).toISOString().slice(0, 10)
}

export function buildInvoicePullRequest(state: Pick<InvoicePullState, 'iterator_id' | 'from_date'>): string {
  const fromDate = state.from_date ?? windowStart()
  return state.iterator_id
    ? buildInvoicePullRq({ iterator: 'Continue', iteratorID: state.iterator_id, maxReturned: INVOICE_PULL_PAGE_SIZE, fromDate })
    : buildInvoicePullRq({ iterator: 'Start', maxReturned: INVOICE_PULL_PAGE_SIZE, fromDate })
}

/** Fresh pull of the last 12 months. Refused while one is running. */
export async function requestInvoicePull(db: Db, opts: { by: string; now?: Date }): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const now = opts.now ?? new Date()
  const at = now.toISOString()
  const { data, error } = await db
    .from('qb_invoice_pull_state')
    .update({ status: 'requested', iterator_id: null, pulled_count: 0, error_message: null, from_date: windowStart(now), requested_at: at, completed_at: null, updated_at: at })
    .eq('id', 1)
    .not('status', 'in', '("requested","in_progress")')
    .select('id')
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
