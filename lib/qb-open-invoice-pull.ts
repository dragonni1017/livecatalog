import type { getAdminClient } from '@/lib/supabase'
import { buildOpenInvoicePullRq } from '@/lib/qbxml'
import { shouldAutoRequestItemPull } from '@/lib/qb-changes'

type Db = ReturnType<typeof getAdminClient>

// Daily pull of UNPAID QuickBooks invoices, any age (migration 0123,
// docs/CUSTOMER-INVOICES-PLAN.md phase 2). The weekly 12-month pull (0105)
// keeps history; this keeps balances current within a day and includes
// unpaid invoices older than 12 months.
//
// - Asks only for unpaid invoices (PaidStatus NotPaidOnly), headers + the
//   0122 details, no lines: small and fast. Same iterator protocol as the
//   other pulls; same filters on every page.
// - Stores with storeInvoicePage(..., withDetails) (every row, every key).
// - After a COMPLETE pull, an invoice still marked unpaid that QuickBooks
//   didn't return was paid (or voided): marked paid, balance 0. Never after a
//   failed or partial pull ("not seen" means nothing then).
// Off with QB_OPEN_INVOICE_PULL=off.

export const OPEN_INVOICE_PULL_EVERY_HOURS = 20
export const OPEN_INVOICE_PAGE_SIZE = 100

export interface OpenInvoicePullState {
  status: 'idle' | 'requested' | 'in_progress' | 'done' | 'error'
  iterator_id: string | null
  pulled_count: number
  requested_at: string | null
  completed_at: string | null
  error_message: string | null
}

export function buildOpenInvoicePullRequest(state: Pick<OpenInvoicePullState, 'iterator_id'>): string {
  return state.iterator_id
    ? buildOpenInvoicePullRq({ iterator: 'Continue', iteratorID: state.iterator_id, maxReturned: OPEN_INVOICE_PAGE_SIZE })
    : buildOpenInvoicePullRq({ iterator: 'Start', maxReturned: OPEN_INVOICE_PAGE_SIZE })
}

/** null before migration 0123 (or on any read error): the pull just doesn't run. */
export async function getOpenInvoicePullState(db: Db): Promise<OpenInvoicePullState | null> {
  const { data, error } = await db.from('qb_open_invoice_pull_state').select('status, iterator_id, pulled_count, requested_at, completed_at, error_message').eq('id', 1).maybeSingle()
  if (error || !data) return null
  return data as OpenInvoicePullState
}

export async function updateOpenInvoicePullState(db: Db, patch: Record<string, unknown>) {
  await db.from('qb_open_invoice_pull_state').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', 1)
}

/** A fresh pull. Refused while one is waiting or running. */
export async function requestOpenInvoicePull(db: Db, by: string, now = new Date()): Promise<boolean> {
  const at = now.toISOString()
  const { data, error } = await db.from('qb_open_invoice_pull_state')
    .update({ status: 'requested', iterator_id: null, pulled_count: 0, error_message: null, requested_at: at, completed_at: null, updated_at: at })
    .eq('id', 1).not('status', 'in', '("requested","in_progress")').select('id')
  if (error || !data?.length) return false
  await db.from('audit_log').insert({ action: 'qb_open_invoice_pull_requested', entity_type: 'qb_invoice_pull', entity_id: '1', entity_label: 'open invoices', new_value: 'requested', performed_by: by })
  return true
}

/** Daily, by itself. Never throws. */
export async function autoRequestOpenInvoicePull(db: Db, now = new Date()): Promise<boolean> {
  try {
    if (process.env.QB_OPEN_INVOICE_PULL === 'off') return false
    const s = await getOpenInvoicePullState(db)
    // A pull that never ran has no dates: shouldAutoRequestItemPull treats that as due.
    if (!s || !shouldAutoRequestItemPull({ status: s.status, requested_at: s.requested_at, completed_at: s.completed_at }, now, OPEN_INVOICE_PULL_EVERY_HOURS)) return false
    return await requestOpenInvoicePull(db, 'qbwc daily open-invoice pull', now)
  } catch {
    return false
  }
}

/**
 * After a complete pull: invoices still marked unpaid that this pull didn't
 * return (pulled_at before it was requested) have been paid or voided.
 * Returns how many were marked paid.
 */
export async function markPaidNotSeen(db: Db, requestedAt: string | null): Promise<number> {
  if (!requestedAt) return 0
  const { data, error } = await db.from('qb_invoices')
    .update({ is_paid: true, balance_cents: 0 })
    .eq('is_paid', false).lt('pulled_at', requestedAt)
    .select('txn_id')
  if (error) { console.error('[qb-open-invoice-pull] mark paid failed:', error.message); return 0 }
  return data?.length ?? 0
}
