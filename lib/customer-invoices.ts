import type { User } from '@supabase/supabase-js'
import { qbCustomerForEmail } from '@/lib/buy-again'

// A signed-in customer's QuickBooks invoices (docs/CUSTOMER-INVOICES-PLAN.md
// phase 3): /account/invoices, invoice detail, printable statement.
//
// Privacy: a login sees invoices ONLY when it is tied to exactly one
// QuickBooks customer, the same rule as Buy again (qbCustomerForEmail: an
// explicit qb_customer_links row, or a CONFIRMED email that belongs to one
// QuickBooks customer and no other). Otherwise: a reason, no data. Every
// read is scoped to that customer, including the invoice detail, so a
// changed URL can't open someone else's invoice.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export const OFFICE_PHONE = '626-552-4120'

/**
 * OFF (2026-12-22): the first daily open-invoice pull found 2,393 "unpaid"
 * invoices, $4.4M across 1,310 customers, back to 2018, 2,202 with nothing
 * applied: payments in QuickBooks evidently aren't applied to invoices (paid
 * by sales receipt / deposit / COD), so QuickBooks' open balances aren't what
 * customers really owe. Customers would see huge false overdue balances.
 * Off = no invoice pages for customers (a "call the office" note), no
 * balance on rep customer pages, no links to them. Turn on only once the
 * office confirms QuickBooks' open invoices are right.
 */
export const INVOICES_ENABLED = false

export type InvoiceAccess =
  | { ok: true; listId: string; customerName: string | null }
  | { ok: false; reason: 'signin' | 'unconfirmed' | 'unmatched' | 'paused' }

/** Who may see which QuickBooks customer's invoices. */
export async function invoiceAccess(db: Db, user: User | null, enabled = INVOICES_ENABLED): Promise<InvoiceAccess> {
  if (!enabled) return { ok: false, reason: 'paused' }
  if (!user?.email) return { ok: false, reason: 'signin' }
  if (!user.email_confirmed_at) return { ok: false, reason: 'unconfirmed' }
  const listId = await qbCustomerForEmail(db, user.email)
  if (!listId) return { ok: false, reason: 'unmatched' }
  const { data } = await db.from('qb_customer_directory').select('full_name, company_name').eq('qb_customer_list_id', listId).maybeSingle()
  const d = data as { full_name: string | null; company_name: string | null } | null
  return { ok: true, listId, customerName: d?.company_name || d?.full_name || null }
}

export interface InvoiceRow {
  txn_id: string
  ref_number: string | null
  txn_date: string
  due_date: string | null
  subtotal_cents: number | null
  balance_cents: number | null
  is_paid: boolean | null
  terms: string | null
  po_number: string | null
}

export interface InvoiceSummary {
  open: InvoiceRow[]
  paid: InvoiceRow[]
  totalOwedCents: number
  overdueCents: number
  overdueCount: number
  /** Statement aging, by days past due (an invoice with no due date ages from its date). */
  aging: { current: number; d1_30: number; d31_60: number; d61_90: number; over90: number }
}

const DAY = 864e5
/** Days past due on `today` (yyyy-mm-dd); 0 or less = not due yet. */
export function daysPastDue(inv: Pick<InvoiceRow, 'due_date' | 'txn_date'>, today: string): number {
  const due = inv.due_date ?? inv.txn_date
  return Math.floor((Date.parse(today) - Date.parse(due)) / DAY)
}

/** Open vs paid, totals, overdue and aging. Pure. Unknown paid state (before details) counts as open only with a balance. */
export function summarizeInvoices(rows: InvoiceRow[], today: string): InvoiceSummary {
  const owed = (r: InvoiceRow) => (r.is_paid === true ? 0 : Math.max(0, r.balance_cents ?? 0))
  const open = rows.filter((r) => owed(r) > 0).sort((a, b) => (a.due_date ?? a.txn_date).localeCompare(b.due_date ?? b.txn_date))
  const paid = rows.filter((r) => r.is_paid === true || (r.is_paid === false && (r.balance_cents ?? 0) <= 0)).sort((a, b) => b.txn_date.localeCompare(a.txn_date))
  const aging = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over90: 0 }
  let overdueCents = 0, overdueCount = 0
  for (const r of open) {
    const d = daysPastDue(r, today)
    const amt = owed(r)
    if (d <= 0) aging.current += amt
    else {
      overdueCents += amt; overdueCount++
      if (d <= 30) aging.d1_30 += amt
      else if (d <= 60) aging.d31_60 += amt
      else if (d <= 90) aging.d61_90 += amt
      else aging.over90 += amt
    }
  }
  return { open, paid, totalOwedCents: open.reduce((n, r) => n + owed(r), 0), overdueCents, overdueCount, aging }
}

const INVOICE_COLS = 'txn_id, ref_number, txn_date, due_date, subtotal_cents, balance_cents, is_paid, terms, po_number'

/** This customer's invoices (newest first) and when QuickBooks was last read. */
export async function loadCustomerInvoices(db: Db, listId: string): Promise<{ rows: InvoiceRow[]; asOf: string | null }> {
  const { data } = await db.from('qb_invoices').select(INVOICE_COLS).eq('customer_list_id', listId).order('txn_date', { ascending: false }).limit(1000)
  const [{ data: open }, { data: hist }] = await Promise.all([
    db.from('qb_open_invoice_pull_state').select('completed_at').eq('id', 1).maybeSingle(),
    db.from('qb_invoice_pull_state').select('completed_at').eq('id', 1).maybeSingle(),
  ])
  const times = [(open as { completed_at: string | null } | null)?.completed_at, (hist as { completed_at: string | null } | null)?.completed_at].filter(Boolean) as string[]
  return { rows: (data ?? []) as InvoiceRow[], asOf: times.sort().at(-1) ?? null }
}

export interface InvoiceLineView { lineNo: number; sku: string | null; name: string; qty: number | null; amountCents: number | null }

/** One invoice, ONLY if it belongs to this customer, with its lines and product names. */
export async function loadCustomerInvoice(db: Db, listId: string, txnId: string): Promise<{ invoice: InvoiceRow; lines: InvoiceLineView[] } | null> {
  const { data } = await db.from('qb_invoices').select(INVOICE_COLS).eq('txn_id', txnId).eq('customer_list_id', listId).maybeSingle()
  if (!data) return null
  const { data: lines } = await db.from('qb_invoice_lines').select('line_no, sku, item_full_name, qty, amount_cents').eq('txn_id', txnId).eq('customer_list_id', listId).order('line_no')
  const ls = (lines ?? []) as { line_no: number; sku: string | null; item_full_name: string | null; qty: number | null; amount_cents: number | null }[]
  const skus = [...new Set(ls.map((l) => l.sku).filter(Boolean))] as string[]
  const { data: prods } = skus.length ? await db.from('products').select('sku, name').in('sku', skus) : { data: [] }
  const name = new Map(((prods ?? []) as { sku: string; name: string }[]).map((p) => [p.sku.toUpperCase(), p.name]))
  return {
    invoice: data as InvoiceRow,
    lines: ls.map((l) => ({ lineNo: l.line_no, sku: l.sku, name: (l.sku && name.get(l.sku.toUpperCase())) || l.item_full_name || l.sku || 'Item', qty: l.qty != null ? Number(l.qty) : null, amountCents: l.amount_cents })),
  }
}

/** Today in Pacific time, yyyy-mm-dd (due dates are the office's dates). */
export function todayPacific(now = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
}
