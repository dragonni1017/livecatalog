'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError, TRANSPORT_ERROR } from '@/lib/admin-fetch'
import type { HoldState } from '@/lib/manager-approval'

const dollars = (c: number) => `$${(c / 100).toFixed(2)}`

/**
 * /admin/orders/[id]: a rep's custom prices waiting for approval (migration
 * 0112). Until approved the order can't be marked Converted or entered in
 * QuickBooks. Shows each hand-priced line against its usual price.
 */
export default function ManagerApprovalPanel({ id, hold, placedBy }: { id: string; hold: HoldState; placedBy: string | null }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  async function approve() {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/admin/api/orders/manager-approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      })
      const err = await readApiError(res, 'Could not approve. Please try again.')
      if (err) setMsg(err)
      else router.refresh()
    } catch {
      setMsg(TRANSPORT_ERROR)
    } finally {
      setBusy(false)
    }
  }

  const tone = hold.held ? 'border-amber-300 bg-amber-50' : 'border-green-200 bg-green-50'
  return (
    <section aria-labelledby="mgr-h" className={`mb-6 rounded-xl border p-5 ${tone}`}>
      <h2 id="mgr-h" className="text-sm font-semibold uppercase tracking-wide text-gray-700">
        {hold.held ? 'Waiting for manager approval' : 'Custom prices approved'}
      </h2>
      <p className="mt-1 text-sm text-gray-800">
        {placedBy ? `${placedBy} set` : 'The rep set'} {hold.lines.length === 1 ? 'a custom price' : `custom prices on ${hold.lines.length} lines`}.
        {hold.held
          ? ' This order can’t be marked Converted or entered in QuickBooks until the prices are approved.'
          : hold.approvedAt
            ? ` Approved${hold.approvedBy ? ` by ${hold.approvedBy}` : ''} on ${new Date(hold.approvedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.`
            : ''}
      </p>
      {hold.lines.length > 0 && (
        <div className="mt-3 overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-600">
              <tr>
                <th scope="col" className="px-3 py-2">Item</th>
                <th scope="col" className="px-3 py-2 text-right">Qty (pcs)</th>
                <th scope="col" className="px-3 py-2 text-right">Usual price</th>
                <th scope="col" className="px-3 py-2 text-right">Rep&apos;s price</th>
                <th scope="col" className="px-3 py-2 text-right">Difference</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {hold.lines.map((l) => {
                const diff = l.unit_price_cents - l.list_unit_price_cents
                const pct = l.list_unit_price_cents > 0 ? Math.round((diff / l.list_unit_price_cents) * 100) : null
                return (
                  <tr key={l.sku}>
                    <td className="px-3 py-2 text-gray-900">
                      {l.name} <span className="font-mono text-xs text-gray-500">{l.sku}</span>
                    </td>
                    <td className="px-3 py-2 text-right text-gray-800">{l.qty.toLocaleString()}</td>
                    <td className="px-3 py-2 text-right text-gray-800">{dollars(l.list_unit_price_cents)}</td>
                    <td className="px-3 py-2 text-right font-semibold text-gray-900">{dollars(l.unit_price_cents)}</td>
                    <td className={`px-3 py-2 text-right ${diff < 0 ? 'text-red-700' : 'text-gray-800'}`}>
                      {diff === 0 ? 'same' : `${diff < 0 ? '−' : '+'}${dollars(Math.abs(diff))}${pct !== null ? ` (${pct > 0 ? '+' : ''}${pct}%)` : ''}`}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className="px-3 py-2 text-xs text-gray-600">Usual price = the list price per piece before any tier discount.</p>
        </div>
      )}
      {hold.held && (
        <div className="mt-3">
          <button
            type="button"
            onClick={approve}
            disabled={busy}
            className="rounded-md bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50"
          >
            {busy ? 'Approving…' : 'Approve custom prices'}
          </button>
          <p role="status" aria-live="polite" className="mt-2 text-sm text-red-700">{msg ?? ''}</p>
        </div>
      )}
    </section>
  )
}
