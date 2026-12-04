'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'
import { caseCountOptions, suggestedCaseCount, withCaseCount, type CaseCountEvidence } from '@/lib/case-count-review'

export interface CaseCountReviewRow {
  id: string
  batch: string
  sku: string
  current_name: string
  current_case_pieces: number | null
  evidence: CaseCountEvidence[]
  reason: string
  status: 'pending' | 'approved' | 'skipped'
  decided_name: string | null
  result: string | null
  product: { id: string; name: string; sold_by: string | null; manually_hidden: boolean | null } | null
}

async function post(body: Record<string, unknown>): Promise<string | null> {
  const res = await fetch('/admin/api/case-count-review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return readApiError(res, 'Could not save.')
}

/** A pending row the bulk buttons may act on: still attached, and its name unchanged since loading. */
const actionable = (r: CaseCountReviewRow) => r.status === 'pending' && !!r.product && r.product.name === r.current_name

function Row({ row, selected, onSelect }: { row: CaseCountReviewRow; selected: boolean; onSelect: (id: string) => void }) {
  const router = useRouter()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const options = useMemo(() => caseCountOptions(row.evidence, row.current_case_pieces), [row])

  async function send(body: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      const err = await post({ id: row.id, ...body })
      if (err) return setError(err)
      router.refresh()
    } catch {
      setError('Network error. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  // The catalog name moved since this row was loaded: the rename will be refused.
  const moved = row.status === 'pending' && row.product && row.product.name !== row.current_name
  const suggestion = suggestedCaseCount(row)

  return (
    <tr className="align-top">
      <td className="w-8 px-2 py-3">
        {actionable(row) && (
          <input type="checkbox" checked={selected} onChange={() => onSelect(row.id)} aria-label={`Select ${row.sku}`} className="mt-1 h-4 w-4" />
        )}
      </td>
      <td className="px-3 py-3">
        <div className="font-mono text-xs font-semibold text-gray-900">{row.sku}</div>
        <div className="mt-1 text-xs text-gray-400">
          {row.product?.sold_by ? `sold by ${row.product.sold_by}` : ''}
          {row.product?.manually_hidden ? ' · hidden' : ''}
        </div>
      </td>
      <td className="px-3 py-3 text-sm text-gray-800">
        {row.current_name}
        <div className="mt-1 text-xs font-semibold text-gray-700">
          Name says {row.current_case_pieces ?? '?'} per case
        </div>
        {moved && <div className="mt-1 text-xs text-amber-700">Now: {row.product!.name}</div>}
      </td>
      <td className="px-3 py-3 text-xs text-gray-700">
        <ul className="space-y-1">
          {row.evidence.map((e, i) => (
            <li key={i}>
              <span className="font-semibold">{e.source}:</span>{' '}
              {e.count != null && <span className="font-semibold text-gray-900">{e.count}</span>} {e.detail}
            </li>
          ))}
        </ul>
        {row.reason && <div className="mt-1 text-gray-500">{row.reason}</div>}
        {row.status === 'pending' && (
          <div className={`mt-1.5 font-semibold ${suggestion ? 'text-green-700' : 'text-amber-700'}`}>
            {suggestion
              ? `${row.evidence.filter((e) => e.count != null).length} sources agree: ${suggestion.count} per case`
              : row.evidence.filter((e) => e.count != null).length === 1
                ? 'Only one source: check before changing'
                : 'Sources disagree or give no usable count: choose below'}
          </div>
        )}
      </td>
      <td className="px-3 py-3">
        {row.status === 'pending' ? (
          <div className="flex flex-col gap-1.5">
            {options.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {options.map((o) => {
                  const next = withCaseCount(row.current_name, o.count)
                  return (
                    <button
                      key={o.count}
                      onClick={() => next && setName(next)}
                      disabled={busy || !next}
                      title={next ? next : 'Not a whole number of packs; type the name instead'}
                      className="rounded-md border border-gray-300 bg-white px-2 py-0.5 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-40"
                    >
                      Use {o.count} ({o.sources.join(', ')})
                    </button>
                  )
                })}
              </div>
            )}
            <textarea
              value={name}
              onChange={(e) => setName(e.target.value)}
              rows={2}
              placeholder="Pick a count above or type the new name"
              disabled={busy}
              className="w-full min-w-[18rem] rounded-md border border-gray-300 px-2 py-1 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
            />
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => send({ action: 'approve', name })}
                disabled={busy || !name.trim()}
                className="rounded-md bg-green-600 px-3 py-1 text-xs font-semibold text-white hover:bg-green-700 disabled:opacity-50"
              >
                {busy ? 'Renaming…' : 'Change case count'}
              </button>
              <button
                onClick={() => send({ action: 'skip' })}
                disabled={busy}
                className="rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-50"
              >
                Name is right
              </button>
            </div>
            {error && <div className="text-xs text-red-600">{error}</div>}
            {!error && row.result && <div className="text-xs text-amber-700">Last try: {row.result}</div>}
          </div>
        ) : row.status === 'approved' ? (
          <div className="text-sm">
            <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-700">Changed</span>
            <div className="mt-1 text-gray-800">{row.decided_name}</div>
            {row.result && <div className="mt-1 text-xs text-gray-500">{row.result}</div>}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-600">Kept</span>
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

export default function CaseCountReviewTable({ rows }: { rows: CaseCountReviewRow[] }) {
  const router = useRouter()
  const [view, setView] = useState<'pending' | 'approved' | 'skipped'>('pending')
  const [agree, setAgree] = useState<'all' | 'agree' | 'disagree'>('all')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulk, setBulk] = useState<{ done: number; total: number; what: string } | null>(null)
  const [bulkMsg, setBulkMsg] = useState<string | null>(null)
  const toggle = (id: string) => setSelected((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const counts = useMemo(() => ({
    pending: rows.filter((r) => r.status === 'pending').length,
    approved: rows.filter((r) => r.status === 'approved').length,
    skipped: rows.filter((r) => r.status === 'skipped').length,
  }), [rows])
  const shown = rows.filter((r) => r.status === view && (view !== 'pending' || agree === 'all' || (agree === 'agree') === !!suggestedCaseCount(r)))
  const selectable = view === 'pending' ? shown.filter(actionable) : []
  const picked = selectable.filter((r) => selected.has(r.id))
  const pickedWithSuggestion = picked.filter((r) => suggestedCaseCount(r))

  // Bulk, row by row through the same route as the buttons: each rename keeps
  // its guards (audit first; Erply, then WooCommerce, then the catalog, each
  // refusing if its live name changed). Failures are listed afterwards.
  async function runBulk(what: string, list: CaseCountReviewRow[], body: (r: CaseCountReviewRow) => Record<string, unknown>) {
    setBulkMsg(null)
    const failed: string[] = []
    for (let i = 0; i < list.length; i++) {
      setBulk({ done: i, total: list.length, what })
      try {
        const err = await post({ id: list[i].id, ...body(list[i]) })
        if (err) failed.push(`${list[i].sku}: ${err}`)
      } catch {
        failed.push(`${list[i].sku}: network error`)
      }
    }
    setBulk(null)
    setSelected(new Set())
    setBulkMsg(`${what}: ${list.length - failed.length} of ${list.length} done.${failed.length ? ` Not done: ${failed.slice(0, 5).join('; ')}${failed.length > 5 ? `; and ${failed.length - 5} more` : ''}` : ''}`)
    router.refresh()
  }
  async function useSuggested() {
    const list = pickedWithSuggestion
    const without = picked.length - list.length
    if (!confirm(`Rename ${list.length} products to the count two or more of their sources agree on? Each is renamed in Erply, ly-usa.com and the catalog.${without ? ` ${without} selected rows have no agreed count and are left for you to choose.` : ''}`)) return
    await runBulk('Changed case count', list, (r) => ({ action: 'approve', name: suggestedCaseCount(r)!.name }))
  }
  async function keepNames() {
    if (!confirm(`Keep the current name for ${picked.length} products ("Name is right")? Nothing is renamed.`)) return
    await runBulk('Kept the name', picked, () => ({ action: 'skip' }))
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
            {v === 'pending' ? 'To decide' : v === 'approved' ? 'Changed' : 'Kept'} ({counts[v]})
          </button>
        ))}
        {view === 'pending' && (
          <select value={agree} onChange={(e) => setAgree(e.target.value as 'all' | 'agree' | 'disagree')} className="ml-2 rounded-md border border-gray-300 bg-white py-1.5 pl-2 pr-7 text-sm text-gray-900">
            <option value="all">All rows</option>
            <option value="agree">Two or more sources agree</option>
            <option value="disagree">Sources disagree</option>
          </select>
        )}
        {view === 'pending' && selectable.length > 0 && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {bulk && <span className="text-sm text-gray-600">{bulk.what} {bulk.done + 1} of {bulk.total}…</span>}
            <button
              onClick={() => setSelected(picked.length === selectable.length ? new Set() : new Set(selectable.map((r) => r.id)))}
              disabled={!!bulk}
              className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
            >
              {picked.length === selectable.length ? 'Clear selection' : `Select all ${selectable.length} shown`}
            </button>
            {pickedWithSuggestion.length > 0 && (
              <button onClick={useSuggested} disabled={!!bulk} className="rounded-md bg-green-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-60">
                Use the agreed count for {pickedWithSuggestion.length}
              </button>
            )}
            {picked.length > 0 && (
              <button onClick={keepNames} disabled={!!bulk} className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">
                Name is right for {picked.length}
              </button>
            )}
          </div>
        )}
      </div>
      {bulkMsg && <p className="mb-3 rounded-md bg-gray-100 px-3 py-2 text-sm text-gray-700">{bulkMsg}</p>}
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="w-full text-left">
          <thead className="border-b border-gray-200 bg-gray-50 text-xs font-semibold uppercase tracking-wide text-gray-500">
            <tr>
              <th className="w-8 px-2 py-3"><span className="sr-only">Select</span></th>
              <th className="px-3 py-3">SKU</th>
              <th className="px-3 py-3">Current name</th>
              <th className="px-3 py-3">What the sources say (pieces per case)</th>
              <th className="px-3 py-3">Decision</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {shown.map((r) => <Row key={r.id} row={r} selected={selected.has(r.id)} onSelect={toggle} />)}
            {shown.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-10 text-center text-sm text-gray-400">Nothing here.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
