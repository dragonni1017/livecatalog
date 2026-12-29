import type { getAdminClient } from '@/lib/supabase'

// Only .from() is used, so any client shape the callers pass works.
type Db = Pick<ReturnType<typeof getAdminClient>, 'from'>

// "How fresh are the QuickBooks invoices?" for every page that shows sales
// from them (customer activity, rep sales, calls that worked, invoices).
//
// Starting a pull clears qb_invoice_pull_state.completed_at, and pages used
// to read that as "no data yet": every week, while the automatic pull ran
// (an hour or more through the Web Connector), Rep activity, My customers
// and the rep home showed "—" for everyone (found 2026-12-29). The invoices
// from the last pull are still there, so: while a pull runs, use them, dated
// by when they were last read (qb_invoices.pulled_at).

export interface InvoiceDataState {
  /** When the invoices were last read from QuickBooks; null = none yet. */
  asOf: string | null
  /** A pull is running now (asOf is the previous one). */
  refreshing: boolean
}

export async function invoiceDataState(db: Db): Promise<InvoiceDataState> {
  const { data, error } = await db.from('qb_invoice_pull_state').select('status, completed_at').eq('id', 1).maybeSingle()
  if (error) return { asOf: null, refreshing: false }
  const state = data as { status: string | null; completed_at: string | null } | null
  if (state?.completed_at) return { asOf: state.completed_at, refreshing: false }
  // No finished pull on record: either never pulled, or one is running now.
  const { data: last, error: lastErr } = await db.from('qb_invoices').select('pulled_at').order('pulled_at', { ascending: false }).limit(1).maybeSingle()
  const lastAt = lastErr ? null : ((last as { pulled_at: string | null } | null)?.pulled_at ?? null)
  return { asOf: lastAt, refreshing: !!state && !!lastAt }
}
