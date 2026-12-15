import { formatPriceCents as formatPrice } from '@/lib/order-rules'
import { unitLabel } from '@/lib/order-units'
import { stripCsSuffix } from '@/lib/pack'
import type { QuoteSnapshot } from '@/lib/quotes'
import type { QuoteResponse } from '@/lib/quotes-shared'
import PrintButton from '@/components/admin/PrintButton'
import QuoteRespond from '@/components/catalog/QuoteRespond'

function longDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
}

export interface QuoteViewData {
  label: string
  owner_email: string
  contact: unknown
  notes: string | null
  po_number: string | null
  shared_at: string | null
  quote_snapshot: unknown
  customer_response: string | null
  customer_response_at: string | null
  submitted_at: string | null
}

/** The quote as the customer sees it at /quote/<token> (lib/quotes.ts). */
export default function QuoteView({ token, q }: { token: string; q: QuoteViewData }) {
  const snap = q.quote_snapshot as QuoteSnapshot
  const contact = (q.contact ?? {}) as { name?: string; company?: string; shipAddress1?: string; shipCity?: string; shipState?: string; shipZip?: string }
  const forWhom = [contact.company, contact.name].filter(Boolean).join(' · ')

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Quote: {q.label}</h1>
          <p className="mt-1 text-sm text-gray-600">
            From L &amp; Y USA{q.shared_at ? `, ${longDate(q.shared_at)}` : ''}
            {forWhom ? <> · for <span className="font-medium text-gray-900">{forWhom}</span></> : null}
          </p>
          <p className="text-sm text-gray-600">
            Your sales rep: <a href={`mailto:${q.owner_email}`} className="text-red-600 underline hover:text-red-700">{q.owner_email}</a>
          </p>
        </div>
        <div className="print:hidden">
          <PrintButton />
        </div>
      </div>

      {q.submitted_at && (
        <p className="mb-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900">This quote has been placed as an order.</p>
      )}

      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm print:shadow-none">
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr className="border-b border-gray-100 bg-gray-50 text-left text-xs font-medium uppercase tracking-wide text-gray-500">
              <th scope="col" className="px-4 py-3">Product</th>
              <th scope="col" className="w-36 px-3 py-3 text-right">Qty</th>
              <th scope="col" className="w-24 px-3 py-3 text-right">Each</th>
              <th scope="col" className="w-28 px-4 py-3 text-right">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {snap.lines.map((l) => (
              <tr key={l.sku} className="align-top">
                <td className="px-4 py-3">
                  <span className="block break-words text-gray-900">{stripCsSuffix(l.name)}</span>
                  <span className="font-mono text-xs text-gray-500">{l.sku}</span>
                </td>
                <td className="px-3 py-3 text-right text-gray-700">
                  {unitLabel(l.qty, l.unit, l.unit_size) ?? l.qty}
                </td>
                <td className="px-3 py-3 text-right text-gray-700">{l.price_label ?? formatPrice(l.unit_price_cents)}</td>
                <td className="px-4 py-3 text-right font-medium text-gray-900">{formatPrice(l.line_total_cents)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-gray-200 bg-gray-50">
            <tr>
              <td colSpan={3} className="px-4 py-3 text-right font-semibold text-gray-700">Subtotal</td>
              <td className="px-4 py-3 text-right font-bold text-gray-900">{formatPrice(snap.subtotal_cents)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="mt-2 text-xs text-gray-600">
        Prices as quoted{q.shared_at ? ` on ${longDate(q.shared_at)}` : ''}, before tax and shipping. Stock and final prices are
        confirmed when the order is placed.
        {snap.unavailable.length > 0 && ` Not included (no longer available): ${snap.unavailable.map((n) => stripCsSuffix(n)).join(', ')}.`}
      </p>
      {(q.po_number || q.notes) && (
        <div className="mt-4 rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
          {q.po_number && <p>PO number: {q.po_number}</p>}
          {q.notes && <p className="whitespace-pre-line">Notes: {q.notes}</p>}
        </div>
      )}

      {!q.submitted_at && (
        <div className="mt-6 print:hidden">
          <QuoteRespond token={token} initial={(q.customer_response as QuoteResponse | null) ?? null} initialAt={q.customer_response_at ?? null} />
        </div>
      )}
    </div>
  )
}
