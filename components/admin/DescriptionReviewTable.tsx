'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'
import { resolveCdnImage } from '@/lib/image'
import { bulkApprovable } from '@/lib/description-review-bulk'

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

async function post(body: Record<string, unknown>): Promise<string | null> {
  const res = await fetch('/admin/api/description-review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return readApiError(res, 'Could not save.')
}

function Row({ row, onEdited, selected, onSelect }: { row: DescriptionReviewRow; onEdited: (id: string, edited: boolean) => void; selected: boolean; onSelect: (id: string) => void }) {
  const router = useRouter()
  const [text, setText] = useState(row.proposed)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function send(body: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      const err = await post({ id: row.id, ...body })
      if (err) return setError(err)
      onEdited(row.id, false)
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
      <td className="w-8 px-2 py-3">
        {row.status === 'pending' && row.product && (
          <input type="checkbox" checked={selected} onChange={() => onSelect(row.id)} aria-label={`Select ${row.sku}`} className="mt-1 h-4 w-4" />
        )}
      </td>
      <td className="px-3 py-3 w-40">
        {p?.image_url ? (
          <a href={p.image_url} target="_blank" rel="noreferrer" title="Open the full photo">
            {/* Resized: the full originals made a long queue slow to open. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={resolveCdnImage(p.image_url, 400) ?? p.image_url} alt={row.sku} loading="lazy" className="h-36 w-36 rounded-md border border-gray-200 bg-white object-contain" />
          </a>
        ) : (
          <div className="flex h-36 w-36 items-center justify-center rounded-md border border-dashed border-gray-300 text-xs text-gray-400">No photo</div>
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
              onChange={(e) => { setText(e.target.value); onEdited(row.id, e.target.value.trim() !== row.proposed) }}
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
  const router = useRouter()
  const [view, setView] = useState<'pending' | 'approved' | 'skipped'>('pending')
  const [edited, setEdited] = useState<Set<string>>(new Set())
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null)
  const [bulkMsg, setBulkMsg] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const onEdited = (id: string, isEdited: boolean) =>
    setEdited((s) => { if (s.has(id) === isEdited) return s; const n = new Set(s); if (isEdited) n.add(id); else n.delete(id); return n })
  const [notes, setNotes] = useState<'all' | 'with' | 'without'>('all')
  const counts = useMemo(() => ({
    pending: rows.filter((r) => r.status === 'pending').length,
    approved: rows.filter((r) => r.status === 'approved').length,
    skipped: rows.filter((r) => r.status === 'skipped').length,
  }), [rows])
  // Products on the website first: those are the descriptions customers see.
  const shown = rows
    .filter((r) => r.status === view && (notes === 'all' || (notes === 'with') === Boolean(r.problem)))
    .sort((a, b) => Number(!!a.product?.manually_hidden) - Number(!!b.product?.manually_hidden))

  // Approve all: pending rows in view WITHOUT a photo note and not being
  // edited, one at a time through the same route as the button (it refuses a
  // product that has gained a description and writes the audit row).
  const bulkRows = view === 'pending' ? bulkApprovable(shown, edited) : []
  const bulkOnSite = bulkRows.filter((r) => !r.product?.manually_hidden).length
  // Selected rows: the reviewer has read their notes. Edited rows are left
  // out (their Approve edit button saves the edit).
  const selectedRows = view === 'pending' ? shown.filter((r) => selected.has(r.id) && !edited.has(r.id) && r.product) : []

  async function approveAll() {
    if (!confirm(`Approve ${bulkRows.length} descriptions as written (rows without a photo note)? Each one goes on its product right away; ${bulkOnSite} are on the website.`)) return
    await approveList(bulkRows)
  }
  async function approveSelected() {
    if (!confirm(`Approve the ${selectedRows.length} selected descriptions as written? Their photo notes stay on record but aren't acted on.`)) return
    await approveList(selectedRows)
    setSelected(new Set())
  }
  async function approveList(list: DescriptionReviewRow[]) {
    setBulkMsg(null)
    const failed: string[] = []
    for (let i = 0; i < list.length; i++) {
      setBulk({ done: i, total: list.length })
      try {
        const err = await post({ id: list[i].id, action: 'approve', description: list[i].proposed })
        if (err) failed.push(`${list[i].sku}: ${err}`)
      } catch {
        failed.push(`${list[i].sku}: network error`)
      }
    }
    setBulk(null)
    setBulkMsg(`Approved ${list.length - failed.length} of ${list.length}.${failed.length ? ` Not approved: ${failed.slice(0, 5).join('; ')}${failed.length > 5 ? `; and ${failed.length - 5} more` : ''}` : ''}`)
    router.refresh()
  }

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
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {bulk && <span className="text-sm text-gray-600">Approving {bulk.done + 1} of {bulk.total}…</span>}
          {view === 'pending' && shown.length > 0 && (
            <button
              onClick={() => setSelected(selectedRows.length === shown.filter((r) => r.product).length ? new Set() : new Set(shown.filter((r) => r.product).map((r) => r.id)))}
              disabled={!!bulk}
              className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
            >
              {selectedRows.length && selectedRows.length === shown.filter((r) => r.product).length ? 'Clear selection' : `Select all ${shown.filter((r) => r.product).length} shown`}
            </button>
          )}
          {selectedRows.length > 0 && (
            <button onClick={approveSelected} disabled={!!bulk} className="rounded-md bg-green-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-60">
              Approve {selectedRows.length} selected
            </button>
          )}
          {bulkRows.length > 0 && (
            <button onClick={approveAll} disabled={!!bulk} className="rounded-md border border-green-600 bg-white px-3 py-1.5 text-sm font-semibold text-green-700 hover:bg-green-50 disabled:opacity-60">
              Approve all {bulkRows.length} without a note
            </button>
          )}
        </div>
      </div>
      {bulkMsg && <p className="mb-3 rounded-md bg-gray-100 px-3 py-2 text-sm text-gray-700">{bulkMsg}</p>}
      {view === 'pending' && (
        <p className="mb-3 text-xs text-gray-500">
          Rows with a photo note need a look: most notes are about the pack count in the product&apos;s name, and the description is
          still fine. Tick the ones that are, then Approve selected. Approve all only takes rows without a note. Rows you&apos;re
          editing are left out of both; save those with their own Approve edit button.
        </p>
      )}
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="w-full text-left">
          <thead className="border-b border-gray-200 bg-gray-50 text-xs font-semibold uppercase tracking-wide text-gray-500">
            <tr>
              <th className="w-8 px-2 py-3"><span className="sr-only">Select</span></th>
              <th className="px-3 py-3">Photo</th>
              <th className="px-3 py-3">Product</th>
              <th className="px-3 py-3">Description</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {shown.map((r) => <Row key={r.id} row={r} onEdited={onEdited} selected={selected.has(r.id)} onSelect={toggle} />)}
            {shown.length === 0 && (
              <tr><td colSpan={4} className="px-4 py-10 text-center text-sm text-gray-400">Nothing here.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
