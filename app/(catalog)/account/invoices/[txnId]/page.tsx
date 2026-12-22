import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { formatPriceCents } from '@/lib/order-rules'
import { daysPastDue, invoiceAccess, loadCustomerInvoice, OFFICE_PHONE, todayPacific } from '@/lib/customer-invoices'
import PrintButton from '@/components/admin/PrintButton'
import InvoiceAccessMessage from '../InvoiceAccessMessage'

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: { params: Promise<{ txnId: string }> }) {
  void params
  return { title: 'Invoice', robots: { index: false } }
}

const fmtDate = (d: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—')
const money = (c: number | null) => (c == null ? '—' : formatPriceCents(c))

// One invoice, printable. Loaded ONLY if it belongs to the signed-in
// customer's QuickBooks account (lib/customer-invoices.ts): anything else is
// "not found", so a changed URL shows nothing.
export default async function InvoiceDetailPage({ params }: { params: Promise<{ txnId: string }> }) {
  const { txnId } = await params
  const user = await getSessionUser()
  if (!user) redirect('/login?from=/account/invoices')
  const db = getAdminClient()
  const access = await invoiceAccess(db, user)
  if (!access.ok) return <div className="mx-auto max-w-3xl"><h1 className="text-2xl font-bold text-gray-900">Invoice</h1><InvoiceAccessMessage reason={access.reason} /></div>
  const found = await loadCustomerInvoice(db, access.listId, decodeURIComponent(txnId).slice(0, 80))
  if (!found) notFound()
  const { invoice: inv, lines } = found
  const late = inv.is_paid ? 0 : daysPastDue(inv, todayPacific())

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
            {access.customerName && <div className="mt-3 text-sm"><span className="text-gray-500">Bill to:</span> <span className="font-semibold text-gray-900">{access.customerName}</span></div>}
          </div>
          <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-sm">
            <dt className="text-gray-500">Invoice</dt><dd><h1 className="font-mono text-base font-semibold text-gray-900">{inv.ref_number ?? '—'}</h1></dd>
            <dt className="text-gray-500">Date</dt><dd className="text-gray-900">{fmtDate(inv.txn_date)}</dd>
            <dt className="text-gray-500">Due</dt><dd className="text-gray-900">{fmtDate(inv.due_date)}</dd>
            {inv.terms && <><dt className="text-gray-500">Terms</dt><dd className="text-gray-900">{inv.terms}</dd></>}
            {inv.po_number && <><dt className="text-gray-500">PO</dt><dd className="text-gray-900">{inv.po_number}</dd></>}
          </dl>
        </header>

        {lines.length > 0 ? (
          <table className="mt-4 w-full text-left text-sm">
            <thead className="border-b border-gray-200 text-xs uppercase text-gray-500">
              <tr><th className="py-2 pr-2">Item</th><th className="py-2 pr-2 text-right">Qty</th><th className="py-2 text-right">Amount</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {lines.map((l) => (
                <tr key={l.lineNo}>
                  <td className="py-2 pr-2"><div className="text-gray-900">{l.name}</div>{l.sku && <div className="font-mono text-xs text-gray-500">{l.sku}</div>}</td>
                  <td className="py-2 pr-2 text-right tabular-nums">{l.qty ?? ''}</td>
                  <td className="py-2 text-right tabular-nums">{money(l.amountCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="mt-4 text-sm text-gray-500">Line items for this invoice aren&apos;t available online. Call the office for a copy.</p>
        )}

        <dl className="mt-4 ml-auto grid w-full max-w-xs grid-cols-[1fr_auto] gap-y-1 border-t border-gray-200 pt-3 text-sm">
          <dt className="text-gray-600">Subtotal</dt><dd className="text-right tabular-nums text-gray-900">{money(inv.subtotal_cents)}</dd>
          <dt className="font-semibold text-gray-900">Still owed</dt><dd className="text-right font-semibold tabular-nums text-gray-900">{inv.is_paid ? formatPriceCents(0) : money(inv.balance_cents)}</dd>
        </dl>
        <p className="mt-3 text-sm">
          {inv.is_paid ? <span className="font-semibold text-green-700">Paid. Thank you.</span>
            : late > 0 ? <span className="font-semibold text-red-700">{late} days past due.</span>
              : null}
          {!inv.is_paid && <span className="text-gray-700"> To pay, call the office at {OFFICE_PHONE}.</span>}
        </p>
      </article>
    </div>
  )
}
