'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { FIELD_LABEL, STATUS_LABEL, type SuggestStatus } from '@/lib/customer-info-suggestions'
import type { SuggestionView } from '@/lib/customer-info-suggestions-db'

// /admin/customer-info: tick rows, then Done / Dismiss / Reopen; or mark every
// open one QuickBooks already has as done in one go. CSV for keying.
export default function SuggestionsTable({ initial, status }: { initial: SuggestionView[]; status: SuggestStatus | 'all' }) {
  const router = useRouter()
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const inQb = initial.filter((r) => r.status === 'open' && r.inQuickBooks).length

  async function post(body: object, done: (n: number) => string) {
    setBusy(true)
    setMsg(null)
    const res = await fetch('/admin/api/customer-info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    const data = res ? await res.json().catch(() => ({})) : {}
    setBusy(false)
    if (!res?.ok) return setMsg({ ok: false, text: data.error ?? 'Could not save. Please try again.' })
    setPicked(new Set())
    setMsg({ ok: true, text: done(data.updated ?? 0) })
    router.refresh()
  }
  const set = (s: SuggestStatus) => post({ action: 'set', ids: [...picked], status: s }, (n) => `${n} marked ${STATUS_LABEL[s].toLowerCase()}.`)
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const allPicked = initial.length > 0 && initial.every((r) => picked.has(r.id))
  const btn = 'rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50'

  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy || picked.size === 0} onClick={() => set('done')} className="rounded-md bg-green-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50">
          Done ({picked.size})
        </button>
        <button type="button" disabled={busy || picked.size === 0} onClick={() => set('dismissed')} className={btn}>Dismiss</button>
        {status !== 'open' && <button type="button" disabled={busy || picked.size === 0} onClick={() => set('open')} className={btn}>Reopen</button>}
        {inQb > 0 && (
          <button type="button" disabled={busy} onClick={() => post({ action: 'done_in_quickbooks' }, (n) => `${n} already in QuickBooks marked done.`)} className={btn}>
            Mark the {inQb} already in QuickBooks done
          </button>
        )}
        <a href={`/admin/api/customer-info?status=${status}`} className="ml-auto text-sm text-red-700 underline">Download for QuickBooks (CSV)</a>
      </div>
      <p role="status" aria-live="polite" className={`mt-2 min-h-5 text-sm ${msg?.ok ? 'text-green-700' : 'text-red-700'}`}>{msg?.text ?? ''}</p>

      {initial.length === 0 ? (
        <p className="mt-2 rounded-md bg-white px-4 py-6 text-center text-sm text-gray-600">
          {status === 'open' ? 'Nothing waiting. Reps suggest missing info from their customer pages.' : 'None.'}
        </p>
      ) : (
        <div className="mt-2 overflow-x-auto rounded-xl border border-gray-200 bg-white">
          <table className="w-full text-sm">
            <caption className="sr-only">Customer info suggested by reps</caption>
            <thead className="bg-gray-50 text-left text-xs text-gray-600">
              <tr>
                <th className="px-3 py-2">
                  <input type="checkbox" aria-label="Select all" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(initial.map((r) => r.id)))} />
                </th>
                <th className="px-3 py-2">QuickBooks customer</th>
                <th className="px-3 py-2">Field</th>
                <th className="px-3 py-2">Suggested</th>
                <th className="px-3 py-2">QuickBooks has now</th>
                <th className="px-3 py-2">Rep</th>
                <th className="px-3 py-2">When</th>
                <th className="px-3 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {initial.map((r) => (
                <tr key={r.id} className={picked.has(r.id) ? 'bg-red-50' : undefined}>
                  <td className="px-3 py-2">
                    <input type="checkbox" aria-label={`Select ${FIELD_LABEL[r.field]} for ${r.customer_name}`} checked={picked.has(r.id)} onChange={() => toggle(r.id)} />
                  </td>
                  <td className="px-3 py-2 text-gray-900">{r.customer_name}</td>
                  <td className="px-3 py-2 text-gray-700">{FIELD_LABEL[r.field]}</td>
                  <td className="max-w-xs break-words px-3 py-2 font-medium text-gray-900">{r.value}</td>
                  <td className="max-w-xs break-words px-3 py-2">
                    {r.field === 'note' ? <span className="text-gray-500">—</span> : r.inQuickBooks ? (
                      <span className="text-green-700">In QuickBooks ✓</span>
                    ) : (
                      <span className="text-gray-700">{r.qbNow ?? <span className="text-amber-800">missing</span>}</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-gray-700">{r.suggested_by}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-gray-700">{new Date(r.suggested_at).toLocaleDateString('en-US')}</td>
                  <td className="px-3 py-2 text-gray-700">{STATUS_LABEL[r.status]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
