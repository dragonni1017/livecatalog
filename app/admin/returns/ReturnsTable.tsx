'use client'

import { useState } from 'react'
import Link from 'next/link'
import { formatPriceCents } from '@/lib/order-rules'
import { RETURN_REASONS, RETURN_STATUS_LABEL, returnTotalCents, type ReturnRequest } from '@/lib/returns'

export type ReturnRow = ReturnRequest & {
  order: { id: string; reference_code: string; customer_name: string; customer_email: string; customer_company: string | null } | null
}

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

export default function ReturnsTable({ initialRows }: { initialRows: ReturnRow[] }) {
  const [rows, setRows] = useState(initialRows)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [notify, setNotify] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})

  async function act(row: ReturnRow, action: 'approve' | 'decline' | 'credit' | 'uncredit') {
    if (action === 'decline' && !confirm(`Decline ${row.rma_number}?${notify[row.id] === false ? '' : ' The customer will be emailed.'}`)) return
    setBusy(row.id)
    setErrors((e) => ({ ...e, [row.id]: '' }))
    try {
      const res = await fetch('/admin/api/returns', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, action, note: notes[row.id] ?? '', notify: notify[row.id] !== false }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not update the request.')
      setRows((rs) =>
        rs.map((r) =>
          r.id !== row.id
            ? r
            : action === 'credit' || action === 'uncredit'
              ? { ...r, credit_issued_at: json.credit_issued_at, credit_issued_by: json.credit_issued_by }
              : { ...r, status: json.status, decided_at: json.decided_at, decided_by: json.decided_by, decision_note: json.decision_note },
        ),
      )
    } catch (err) {
      setErrors((e) => ({ ...e, [row.id]: err instanceof Error ? err.message : 'Could not update the request.' }))
    } finally {
      setBusy(null)
    }
  }

  return (
    <ul className="space-y-4">
      {rows.map((r) => {
        const o = r.order
        return (
          <li key={r.id} className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-base font-semibold text-gray-900">
                  {r.rma_number}{' '}
                  <span className="text-sm font-normal text-gray-500">· {fmtDate(r.created_at)}</span>
                </p>
                <p className="text-sm text-gray-700">
                  {o ? (
                    <>
                      <Link href={`/admin/orders/${o.id}`} className="font-medium text-red-600 hover:text-red-700">{o.reference_code}</Link>
                      {' · '}{o.customer_company || o.customer_name} <span className="text-gray-500">({o.customer_email})</span>
                    </>
                  ) : (
                    <span className="text-gray-500">Order deleted</span>
                  )}
                </p>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  r.status === 'approved' ? 'bg-green-100 text-green-800' : r.status === 'declined' ? 'bg-gray-100 text-gray-700' : 'bg-amber-100 text-amber-800'
                }`}
              >
                {RETURN_STATUS_LABEL[r.status]}
              </span>
            </div>

            <p className="mt-3 text-sm">
              <span className="font-medium text-gray-900">{RETURN_REASONS[r.reason]}</span>
              {r.details && <span className="whitespace-pre-line text-gray-700">: {r.details}</span>}
            </p>

            <table className="mt-3 w-full text-sm">
              <caption className="sr-only">Items in {r.rma_number}</caption>
              <thead>
                <tr className="text-left text-xs text-gray-500">
                  <th className="pb-1 font-medium">Qty</th>
                  <th className="pb-1 font-medium">Item</th>
                  <th className="pb-1 text-right font-medium">Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {r.items.map((i, k) => (
                  <tr key={k}>
                    <td className="py-1 pr-3 tabular-nums">{i.qty}</td>
                    <td className="py-1 pr-3"><span className="font-mono text-xs text-gray-500">{i.sku}</span> {i.name}</td>
                    <td className="py-1 text-right tabular-nums">{formatPriceCents(i.unit_price_cents * i.qty)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2} className="pt-1 text-right text-xs text-gray-500">Total</td>
                  <td className="pt-1 text-right font-medium tabular-nums">{formatPriceCents(returnTotalCents(r.items))}</td>
                </tr>
              </tfoot>
            </table>

            {r.photo_paths.length > 0 && (
              <p className="mt-2 flex flex-wrap gap-2 text-sm">
                {r.photo_paths.map((_, n) => (
                  <a key={n} href={`/admin/api/returns/${r.id}/photo?n=${n}`} target="_blank" rel="noopener" className="rounded-md border border-gray-300 px-2 py-0.5 text-xs text-gray-700 hover:bg-gray-50">
                    Photo {n + 1} ↗
                  </a>
                ))}
              </p>
            )}

            {r.status === 'requested' ? (
              <div className="mt-4 space-y-2 border-t border-gray-100 pt-3">
                <label htmlFor={`note-${r.id}`} className="block text-xs font-medium text-gray-600">Note to the customer (optional)</label>
                <textarea
                  id={`note-${r.id}`}
                  rows={2}
                  maxLength={1000}
                  value={notes[r.id] ?? ''}
                  onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })}
                  placeholder="e.g. Ship back to our warehouse; we'll credit your account when it arrives."
                  className="block w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
                />
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => act(r, 'approve')}
                    disabled={busy === r.id}
                    className="rounded-md bg-green-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => act(r, 'decline')}
                    disabled={busy === r.id}
                    className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                  >
                    Decline
                  </button>
                  <label className="flex items-center gap-1.5 text-xs text-gray-600">
                    <input
                      type="checkbox"
                      checked={notify[r.id] !== false}
                      onChange={(e) => setNotify({ ...notify, [r.id]: e.target.checked })}
                      className="h-4 w-4 rounded border-gray-300"
                    />
                    Email the customer
                  </label>
                </div>
              </div>
            ) : (
              <div className="mt-4 border-t border-gray-100 pt-3 text-xs text-gray-600">
                {RETURN_STATUS_LABEL[r.status]} {r.decided_at && fmtDate(r.decided_at)}{r.decided_by && ` by ${r.decided_by}`}
                {r.decision_note && <span className="block text-gray-700">Note: {r.decision_note}</span>}
                {r.status === 'approved' && (
                  <label className="mt-2 flex items-center gap-1.5 text-sm text-gray-800">
                    <input
                      type="checkbox"
                      checked={!!r.credit_issued_at}
                      disabled={busy === r.id}
                      onChange={(e) => act(r, e.target.checked ? 'credit' : 'uncredit')}
                      className="h-4 w-4 rounded border-gray-300"
                    />
                    Credit issued in QuickBooks
                    {r.credit_issued_at && (
                      <span className="text-xs text-gray-500">({fmtDate(r.credit_issued_at)}{r.credit_issued_by && `, ${r.credit_issued_by}`})</span>
                    )}
                  </label>
                )}
              </div>
            )}
            {errors[r.id] && <p className="mt-2 text-sm text-red-700" role="alert">{errors[r.id]}</p>}
          </li>
        )
      })}
    </ul>
  )
}
