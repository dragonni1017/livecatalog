import Link from 'next/link'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { formatPriceCents } from '@/lib/order-rules'
import { daysPastDue, invoiceAccess, loadCustomerInvoices, OFFICE_PHONE, summarizeInvoices, todayPacific, type InvoiceRow } from '@/lib/customer-invoices'
import InvoiceAccessMessage from './InvoiceAccessMessage'

export const metadata: Metadata = { title: 'My invoices', robots: { index: false } }
export const dynamic = 'force-dynamic'

// A signed-in customer's QuickBooks invoices (docs/CUSTOMER-INVOICES-PLAN.md):
// what they owe, what's overdue, open invoices, paid history. Only for a
// login tied to exactly one QuickBooks customer (lib/customer-invoices.ts).

const fmtDate = (d: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—')
const money = (c: number | null) => (c == null ? '—' : formatPriceCents(c))

export default async function MyInvoicesPage() {
  const user = await getSessionUser()
  if (!user) redirect('/login?from=/account/invoices')
  const db = getAdminClient()
  const access = await invoiceAccess(db, user)

  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/account" className="-mt-2 mb-4 inline-flex items-center gap-1 py-2 text-sm text-gray-500 hover:text-gray-700">← My account</Link>
      <h1 className="mb-1 text-2xl font-bold text-gray-900">My invoices</h1>
      {!access.ok ? <InvoiceAccessMessage reason={access.reason} /> : <Invoices db={db} listId={access.listId} customerName={access.customerName} />}
    </div>
  )
}

async function Invoices({ db, listId, customerName }: { db: ReturnType<typeof getAdminClient>; listId: string; customerName: string | null }) {
    const { rows, asOf } = await loadCustomerInvoices(db, listId)
    const today = todayPacific()
    const s = summarizeInvoices(rows, today)
    const hasDetails = rows.some((r) => r.ref_number != null || r.is_paid != null)
    return (
      <>
        <p className="mb-5 text-sm text-gray-500">
          {customerName && <>{customerName} · </>}From QuickBooks{asOf ? <>, as of {new Date(asOf).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</> : null}
        </p>

        {!hasDetails ? (
          <p className="rounded-xl border border-gray-200 bg-white p-5 text-sm text-gray-600">
            Your invoices will appear here shortly. For your balance in the meantime, call the office at <a href={`tel:${OFFICE_PHONE}`} className="font-semibold text-gray-900 underline">{OFFICE_PHONE}</a>.
          </p>
        ) : (
          <>
            <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-gray-200 bg-white p-4"><div className="text-2xl font-bold text-gray-900">{money(s.totalOwedCents)}</div><div className="text-sm text-gray-500">Total owed</div></div>
              <div className={`rounded-xl border p-4 ${s.overdueCents ? 'border-red-200 bg-red-50' : 'border-gray-200 bg-white'}`}><div className={`text-2xl font-bold ${s.overdueCents ? 'text-red-700' : 'text-gray-900'}`}>{money(s.overdueCents)}</div><div className="text-sm text-gray-600">Overdue{s.overdueCount ? ` (${s.overdueCount})` : ''}</div></div>
              <div className="rounded-xl border border-gray-200 bg-white p-4"><div className="text-2xl font-bold text-gray-900">{s.open.length}</div><div className="text-sm text-gray-500">Open invoice{s.open.length === 1 ? '' : 's'}</div></div>
            </div>

            <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white p-4 text-sm">
              <span className="text-gray-700">To pay, call the office at <a href={`tel:${OFFICE_PHONE}`} className="font-semibold text-gray-900 underline">{OFFICE_PHONE}</a>.</span>
              <Link href="/account/invoices/statement" className="rounded-lg bg-gray-900 px-4 py-2 font-semibold text-white hover:bg-gray-700">Printable statement</Link>
            </div>

            <InvoiceTable title="Open invoices" rows={s.open} today={today} showOwed empty="Nothing open. Thank you!" />
            <InvoiceTable title="Paid (last 12 months)" rows={s.paid} today={today} empty="No paid invoices in the last 12 months." />
          </>
        )}
      </>
    )
}

function InvoiceTable({ title, rows, today, showOwed = false, empty }: { title: string; rows: InvoiceRow[]; today: string; showOwed?: boolean; empty: string }) {
  return (
    <section className="mb-8" aria-labelledby={`${title}-h`}>
      <h2 id={`${title}-h`} className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">{title}</h2>
      {rows.length === 0 ? (
        <p className="rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-500">{empty}</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white" tabIndex={0} role="region" aria-label={title}>
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="px-3 py-2">Invoice</th><th className="px-3 py-2">Date</th><th className="px-3 py-2">Due</th><th className="px-3 py-2">PO</th>
                <th className="px-3 py-2 text-right">Amount</th>{showOwed && <th className="px-3 py-2 text-right">Still owed</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((r) => {
                const late = showOwed ? daysPastDue(r, today) : 0
                return (
                  <tr key={r.txn_id}>
                    <td className="px-3 py-2"><Link href={`/account/invoices/${encodeURIComponent(r.txn_id)}`} className="font-mono font-semibold text-gray-900 underline">{r.ref_number ?? 'View'}</Link></td>
                    <td className="px-3 py-2 text-gray-700">{fmtDate(r.txn_date)}</td>
                    <td className="px-3 py-2 text-gray-700">{fmtDate(r.due_date)}{late > 0 && <>{' '}<span className="ml-1 rounded bg-red-100 px-1.5 py-0.5 text-xs font-semibold text-red-700">{late} days late</span></>}</td>
                    <td className="px-3 py-2 text-gray-600">{r.po_number ?? ''}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(r.subtotal_cents)}</td>
                    {showOwed && <td className="px-3 py-2 text-right font-semibold tabular-nums text-gray-900">{money(r.balance_cents)}</td>}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
