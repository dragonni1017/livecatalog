'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { REP_SOURCE_LABEL, type RepSource } from '@/lib/customer-reps'

export interface RepRow {
  listId: string
  name: string
  fullName: string
  email: string | null
  phone: string | null
  qbRep: string | null
  rep: string | null
  source: RepSource | null
  lastOrder: string | null
  tier: string | null
}

// QuickBooks customers with their rep; tick some (or all on this page) and set
// or clear a rep for them (/admin/api/customer-reps, action 'assign').
export default function CustomerRepTable({ rows, reps, disabled }: { rows: RepRow[]; reps: string[]; disabled: boolean }) {
  const router = useRouter()
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [bulkRep, setBulkRep] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  async function assign(listIds: string[], repEmail: string | null) {
    if (listIds.length === 0) return
    setBusy(true); setError(null); setDone(null)
    try {
      const res = await fetch('/admin/api/customer-reps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'assign', listIds, repEmail }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not save.')
      const n = json.updated ?? listIds.length
      setDone(repEmail ? `${n} customer${n === 1 ? '' : 's'} now with ${repEmail}.` : `Website rep removed from ${n} customer${n === 1 ? '' : 's'} (QuickBooks' rep applies).`)
      setPicked(new Set())
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.')
    } finally {
      setBusy(false)
    }
  }

  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.listId))
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const off = busy || disabled

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm">
        <p className="text-gray-700">{picked.size} selected</p>
        <div>
          <label htmlFor="bulk-rep" className="mb-1 block text-xs font-medium text-gray-700">Rep for selected</label>
          <select id="bulk-rep" value={bulkRep} onChange={(e) => setBulkRep(e.target.value)} disabled={off} className="rounded-md border border-gray-300 bg-white px-2 py-1.5 disabled:opacity-50">
            <option value="">Choose a rep…</option>
            {reps.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <button type="button" onClick={() => assign([...picked], bulkRep)} disabled={off || !bulkRep || picked.size === 0} className="rounded-md bg-green-700 px-4 py-1.5 font-semibold text-white hover:bg-green-800 disabled:opacity-50">
          Set rep
        </button>
        <button type="button" onClick={() => assign([...picked], null)} disabled={off || picked.size === 0} className="rounded-md border border-gray-300 bg-white px-4 py-1.5 font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
          Remove website rep
        </button>
      </div>
      {done && <p className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800" role="status">{done}</p>}
      {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>}

      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-gray-600">No customers match.</p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-sm">
            <caption className="sr-only">QuickBooks customers and their sales reps</caption>
            <thead className="bg-gray-50 text-left text-xs text-gray-600">
              <tr>
                <th className="px-3 py-2">
                  <input type="checkbox" checked={allPicked} disabled={off} aria-label="Select every customer on this page" className="h-4 w-4 rounded border-gray-300"
                    onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((r) => r.listId)))} />
                </th>
                <th className="px-3 py-2">Customer</th>
                <th className="px-3 py-2">Contact</th>
                <th className="px-3 py-2">Sales rep</th>
                <th className="px-3 py-2">Website tier</th>
                <th className="px-3 py-2">Last order</th>
                <th className="px-3 py-2"><span className="sr-only">Change rep</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((r) => (
                <tr key={r.listId}>
                  <td className="px-3 py-2">
                    <input type="checkbox" checked={picked.has(r.listId)} onChange={() => toggle(r.listId)} disabled={off} aria-label={`Select ${r.name}`} className="h-4 w-4 rounded border-gray-300" />
                  </td>
                  <td className="px-3 py-2">
                    <span className="font-medium text-gray-900">{r.name}</span>
                    {r.fullName !== r.name && <span className="block text-xs text-gray-600">{r.fullName}</span>}
                  </td>
                  <td className="px-3 py-2 text-gray-700">
                    <span className="block break-all">{r.email || '—'}</span>
                    {r.phone && <span className="block text-xs text-gray-600">{r.phone}</span>}
                  </td>
                  <td className="px-3 py-2">
                    <span className={r.rep ? 'text-gray-900' : 'text-amber-700'}>{r.rep ?? 'No rep'}</span>
                    <span className="block text-xs text-gray-600">
                      {r.source ? REP_SOURCE_LABEL[r.source] : ''}
                      {r.qbRep && `${r.source ? ' · ' : ''}QuickBooks: ${r.qbRep}`}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-gray-700">{r.tier ?? '—'}</td>
                  <td className="px-3 py-2 text-gray-700">{r.lastOrder ? new Date(r.lastOrder).toLocaleDateString('en-US') : '—'}</td>
                  <td className="px-3 py-2">
                    <select
                      aria-label={`Sales rep for ${r.name}`}
                      value=""
                      disabled={off}
                      onChange={(e) => { const v = e.target.value; if (v === '__clear') assign([r.listId], null); else if (v) assign([r.listId], v) }}
                      className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs disabled:opacity-50"
                    >
                      <option value="">Change…</option>
                      {reps.map((rep) => <option key={rep} value={rep}>{rep}</option>)}
                      {r.source === 'site' && <option value="__clear">Remove website rep</option>}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
