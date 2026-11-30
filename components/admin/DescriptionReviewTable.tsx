'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'

export interface DescriptionReviewRow {
  id: string
  batch: string
  sku: string
  proposed: string
  problem: string
  status: 'pending' | 'approved' | 'skipped'
  decided_description: string | null
  product: { id: string; name: string; description: string | null; image_url: string | null; manually_hidden: boolean } | null
}

function Row({ row }: { row: DescriptionReviewRow }) {
  const router = useRouter()
  const [text, setText] = useState(row.proposed)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function send(body: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/admin/api/description-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, ...body }),
      })
      const err = await readApiError(res, 'Could not save.')
      if (err) return setError(err)
      router.refresh()
    } catch {
      setError('Network error. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const p = row.product
  return (
    <tr className="align-top">
      <td className="px-3 py-3 w-32">
        {p?.image_url ? (
          <a href={p.image_url} target="_blank" rel="noreferrer">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.image_url} alt={row.sku} className="h-28 w-28 rounded-md border border-gray-200 bg-white object-contain" />
          </a>
        ) : (
          <div className="flex h-28 w-28 items-center justify-center rounded-md border border-dashed border-gray-300 text-xs text-gray-400">No photo</div>
        )}
      </td>
      <td className="px-3 py-3">
        <div className="font-mono text-xs font-semibold text-gray-900">{row.sku}</div>
        <div className="mt-1 text-sm text-gray-800">{p?.name ?? '(product removed)'}</div>
        <div className="mt-1 text-xs text-gray-400">{p?.manually_hidden ? 'Hidden on the website' : 'On the website'}</div>
        {row.problem && (
          <div className="mt-2 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800">
            <span className="font-semibold">Photo note:</span> {row.problem}
          </div>
        )}
      </td>
      <td className="px-3 py-3">
        {row.status === 'pending' ? (
          <div className="flex flex-col gap-1.5">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              disabled={busy}
              className="w-full min-w-[20rem] rounded-md border border-gray-300 px-2 py-1 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
            />
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => send({ action: 'approve', description: text })}
                disabled={busy || !text.trim()}
                className="rounded-md bg-green-600 px-3 py-1 text-xs font-semibold text-white hover:bg-green-700 disabled:opacity-50"
              >
                {busy ? 'Saving…' : text.trim() === row.proposed ? 'Approve' : 'Approve edit'}
              </button>
              <button
                onClick={() => send({ action: 'skip' })}
                disabled={busy}
                className="rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-50"
              >
                Skip
              </button>
            </div>
            {error && <div className="text-xs text-red-600">{error}</div>}
          </div>
        ) : row.status === 'approved' ? (
          <div className="text-sm">
            <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-700">Approved</span>
            <div className="mt-1 text-gray-800">{row.decided_description}</div>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-600">Skipped</span>
            <button onClick={() => send({ action: 'reopen' })} disabled={busy} className="text-xs text-red-600 hover:underline disabled:opacity-50">
              Reopen
            </button>
            {error && <span className="text-xs text-red-600">{error}</span>}
          </div>
        )}
      </td>
    </tr>
  )
}

export default function DescriptionReviewTable({ rows }: { rows: DescriptionReviewRow[] }) {
  const [view, setView] = useState<'pending' | 'approved' | 'skipped'>('pending')
  const [notes, setNotes] = useState<'all' | 'with' | 'without'>('all')
  const counts = useMemo(() => ({
    pending: rows.filter((r) => r.status === 'pending').length,
    approved: rows.filter((r) => r.status === 'approved').length,
    skipped: rows.filter((r) => r.status === 'skipped').length,
  }), [rows])
  const shown = rows.filter((r) => r.status === view && (notes === 'all' || (notes === 'with') === Boolean(r.problem)))

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {(['pending', 'approved', 'skipped'] as const).map((v) => (
          <button
            key={v}
            onClick={() => setView(v)}
            className={'rounded-md px-3 py-1.5 text-sm font-semibold ' + (view === v ? 'bg-red-600 text-white' : 'border border-gray-300 bg-white text-gray-700 hover:bg-gray-50')}
          >
            {v === 'pending' ? 'To decide' : v === 'approved' ? 'Approved' : 'Skipped'} ({counts[v]})
          </button>
        ))}
        <select
          value={notes}
          onChange={(e) => setNotes(e.target.value as 'all' | 'with' | 'without')}
          className="ml-2 rounded-md border border-gray-300 bg-white py-1.5 pl-2 pr-7 text-sm text-gray-900"
        >
          <option value="all">All rows</option>
          <option value="with">With a photo note</option>
          <option value="without">Without a note</option>
        </select>
      </div>
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="w-full text-left">
          <thead className="border-b border-gray-200 bg-gray-50 text-xs font-semibold uppercase tracking-wide text-gray-500">
            <tr>
              <th className="px-3 py-3">Photo</th>
              <th className="px-3 py-3">Product</th>
              <th className="px-3 py-3">Description</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {shown.map((r) => <Row key={r.id} row={r} />)}
            {shown.length === 0 && (
              <tr><td colSpan={3} className="px-4 py-10 text-center text-sm text-gray-400">Nothing here.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
