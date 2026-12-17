import { formatPriceCents } from '@/lib/order-rules'
import { daysPastDue, type InvoiceSummary } from '@/lib/customer-invoices'

// A rep's customer: what they owe and what's overdue (docs/CUSTOMER-INVOICES-PLAN.md
// phase 4), from QuickBooks. Rendered only on the rep's own customer page
// (app/rep/customers/[listId], which 404s for anyone else's customer).

const fmtDate = (d: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—')
const SHOWN = 8

export default function CustomerBalance({ summary, today, asOf }: { summary: InvoiceSummary; today: string; asOf: string | null }) {
  const s = summary
  return (
    <section aria-labelledby="balance-h" className={`mt-4 rounded-xl border p-5 text-sm ${s.overdueCents ? 'border-red-200 bg-red-50' : 'border-gray-200 bg-white'}`}>
      <h2 id="balance-h" className="text-xs font-semibold uppercase tracking-wide text-gray-600">Balance (QuickBooks)</h2>
      <p className="mt-1 text-gray-900">
        {s.totalOwedCents === 0 ? (
          <span className="font-semibold">Nothing owed.</span>
        ) : (
          <>
            Owes <span className="text-lg font-bold">{formatPriceCents(s.totalOwedCents)}</span>
            {s.overdueCents > 0 && <> · <span className="font-semibold text-red-700">{formatPriceCents(s.overdueCents)} overdue</span> ({s.overdueCount} invoice{s.overdueCount === 1 ? '' : 's'})</>}
          </>
        )}
        {asOf && <span className="ml-2 text-xs text-gray-600">as of {new Date(asOf).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>}
      </p>
      {s.open.length > 0 && (
        <ul className="mt-2 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
          {s.open.slice(0, SHOWN).map((r) => {
            const late = daysPastDue(r, today)
            return (
              <li key={r.txn_id} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
                <span>
                  <span className="font-mono font-semibold text-gray-900">{r.ref_number ?? 'Invoice'}</span>
                  <span className="ml-2 text-gray-600">due {fmtDate(r.due_date)}</span>
                  {late > 0 && <>{' '}<span className="rounded bg-red-100 px-1.5 py-0.5 text-xs font-semibold text-red-700">{late} days late</span></>}
                  {r.po_number && <span className="ml-2 text-xs text-gray-500">PO {r.po_number}</span>}
                </span>
                <span className="font-semibold tabular-nums text-gray-900">{formatPriceCents(Math.max(0, r.balance_cents ?? 0))}</span>
              </li>
            )
          })}
          {s.open.length > SHOWN && <li className="px-3 py-2 text-xs text-gray-500">and {s.open.length - SHOWN} more open invoices</li>}
        </ul>
      )}
    </section>
  )
}
