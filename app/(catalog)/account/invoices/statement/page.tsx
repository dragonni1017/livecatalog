import Link from 'next/link'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { formatPriceCents } from '@/lib/order-rules'
import { daysPastDue, invoiceAccess, loadCustomerInvoices, OFFICE_PHONE, summarizeInvoices, todayPacific } from '@/lib/customer-invoices'
import PrintButton from '@/components/admin/PrintButton'
import InvoiceAccessMessage from '../InvoiceAccessMessage'

export const metadata: Metadata = { title: 'Statement', robots: { index: false } }
export const dynamic = 'force-dynamic'

const fmtDate = (d: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—')
const money = (c: number | null) => (c == null ? '—' : formatPriceCents(c))

// Printable statement of account: open invoices, total owed, aging (by days
// past due), and how to pay. Same access rule as /account/invoices.
export default async function StatementPage() {
  const user = await getSessionUser()
  if (!user) redirect('/login?from=/account/invoices/statement')
  const db = getAdminClient()
  const access = await invoiceAccess(db, user)
  if (!access.ok) return <div className="mx-auto max-w-3xl"><h1 className="text-2xl font-bold text-gray-900">Statement</h1><InvoiceAccessMessage reason={access.reason} /></div>
  const { rows, asOf } = await loadCustomerInvoices(db, access.listId)
  const today = todayPacific()
  const s = summarizeInvoices(rows, today)
  const buckets: [string, number][] = [['Current', s.aging.current], ['1–30 days', s.aging.d1_30], ['31–60 days', s.aging.d31_60], ['61–90 days', s.aging.d61_90], ['Over 90 days', s.aging.over90]]

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-4 flex items-center justify-between print:hidden">
        <Link href="/account/invoices" className="py-2 text-sm text-gray-500 hover:text-gray-700">← My invoices</Link>
        <PrintButton />
      </div>
      <article className="rounded-xl border border-gray-200 bg-white p-6 print:border-0 print:p-0">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-gray-200 pb-4">
          <div>
            <div className="text-lg font-bold text-gray-900">L &amp; Y USA</div>
            <div className="text-sm text-gray-600">3183 Bandini Blvd, Vernon, CA 90058 · {OFFICE_PHONE}</div>
            {access.customerName && <div className="mt-3 text-sm"><span className="text-gray-500">Statement for:</span> <span className="font-semibold text-gray-900">{access.customerName}</span></div>}
          </div>
          <div className="text-right text-sm">
            <h1 className="text-xl font-bold text-gray-900">Statement</h1>
            <div className="text-gray-600">{fmtDate(today)}</div>
            {asOf && <div className="text-xs text-gray-500">QuickBooks as of {new Date(asOf).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</div>}
          </div>
        </header>

        <table className="mt-4 w-full text-left text-sm">
          <thead className="border-b border-gray-200 text-xs uppercase text-gray-500">
            <tr><th className="py-2 pr-2">Invoice</th><th className="py-2 pr-2">Date</th><th className="py-2 pr-2">Due</th><th className="py-2 pr-2 text-right">Amount</th><th className="py-2 text-right">Still owed</th></tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {s.open.map((r) => {
              const late = daysPastDue(r, today)
              return (
                <tr key={r.txn_id}>
                  <td className="py-2 pr-2 font-mono">{r.ref_number ?? '—'}{r.po_number && <span className="ml-1 font-sans text-xs text-gray-500">PO {r.po_number}</span>}</td>
                  <td className="py-2 pr-2">{fmtDate(r.txn_date)}</td>
                  <td className="py-2 pr-2">{fmtDate(r.due_date)}{late > 0 && <>{' '}<span className="text-xs font-semibold text-red-700">({late} days late)</span></>}</td>
                  <td className="py-2 pr-2 text-right tabular-nums">{money(r.subtotal_cents)}</td>
                  <td className="py-2 text-right tabular-nums font-semibold">{money(r.balance_cents)}</td>
                </tr>
              )
            })}
            {s.open.length === 0 && <tr><td colSpan={5} className="py-4 text-center text-gray-500">Nothing owed. Thank you!</td></tr>}
          </tbody>
        </table>

        <div className="mt-4 grid grid-cols-5 gap-1 border-t border-gray-200 pt-3 text-center text-xs">
          {buckets.map(([label, c]) => (
            <div key={label}><div className="text-gray-500">{label}</div><div className={`font-semibold tabular-nums ${label !== 'Current' && c ? 'text-red-700' : 'text-gray-900'}`}>{formatPriceCents(c)}</div></div>
          ))}
        </div>
        <div className="mt-4 flex items-baseline justify-between border-t border-gray-900 pt-3">
          <span className="text-base font-bold text-gray-900">Total owed</span>
          <span className="text-xl font-bold tabular-nums text-gray-900">{formatPriceCents(s.totalOwedCents)}</span>
        </div>
        <p className="mt-4 text-sm text-gray-700">To pay, call the office at <span className="font-semibold">{OFFICE_PHONE}</span>.</p>
      </article>
    </div>
  )
}
