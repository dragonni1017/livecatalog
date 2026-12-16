'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'
import { pricesFromCase, type QbChangeKind, type QbChangeStatus } from '@/lib/qb-changes'

export interface ChangeRow {
  id: string
  sku: string
  kind: QbChangeKind
  old_value: string | null
  new_value: string | null
  old_case_cents: number | null
  new_case_cents: number | null
  status: QbChangeStatus
  note: string
  result: string | null
  detected_at: string
  product: { id: string; name: string; price_cents: number; case_price_cents: number | null; manually_hidden: boolean } | null
}

const KIND_LABEL: Record<QbChangeKind, string> = { price: 'Price', description: 'Description', new_item: 'New item', inactive: 'Made inactive' }
const TIER_LABEL: Record<string, string> = { distribution_chain: 'Dist/Chain', wholesale: 'Wholesale', exclusive: 'Exclusive' }
const money = (c: number | null | undefined) => (c == null ? '—' : `$${(c / 100).toFixed(2)}`)

/** A price row that Approve (and Approve all) can write. */
const canWrite = (r: ChangeRow) => r.kind === 'price' && !!r.product && (r.new_case_cents ?? 0) > 0

async function post(body: Record<string, unknown>): Promise<string | null> {
  const res = await fetch('/admin/api/quickbooks-changes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return readApiError(res, 'Could not save.')
}

function Effect({ row, multipliers }: { row: ChangeRow; multipliers: Record<string, number> }) {
  if (row.kind !== 'price') {
    if (row.kind === 'new_item') {
      if (row.product) return <span className="text-xs text-gray-500">Already a product. Mark reviewed.</span>
      const p = (row.new_case_cents ?? 0) > 0 ? pricesFromCase(row.new_case_cents!, multipliers) : null
      return (
        <span className="text-xs text-gray-500">
          Create opens New products with it filled in: Erply + catalog, hidden for a photo
          {p ? <>, priced (case {money(row.new_case_cents)}, retail {money(p.retail)})</> : ', at $0 (no QuickBooks price)'}. The row closes once it exists.
        </span>
      )
    }
    return <span className="text-xs text-gray-500">Approve marks it reviewed. Nothing is written.</span>
  }
  if (!row.product) return <span className="text-xs text-amber-700">No catalog product with this SKU.</span>
  if (!((row.new_case_cents ?? 0) > 0)) return <span className="text-xs text-amber-700">QuickBooks price is $0.</span>
  const p = pricesFromCase(row.new_case_cents!, multipliers)
  return (
    <div className="text-xs text-gray-700">
      <div>
        Retail <span className="text-gray-500 line-through">{money(row.product.price_cents)}</span>{' '}
        <span className="font-semibold text-gray-900">{money(p.retail)}</span>
      </div>
      <div className="mt-0.5 text-gray-500">
        {Object.keys(p.tiers).map((code) => `${TIER_LABEL[code] ?? code} ${money(p.tiers[code])}`).join(' · ')}
      </div>
    </div>
  )
}

function Row({ row, multipliers, selected, onToggle }: { row: ChangeRow; multipliers: Record<string, number>; selected: boolean; onToggle: (id: string) => void }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function send(action: string, extra: Record<string, unknown> = {}) {
    setBusy(true)
    setError(null)
    try {
      const err = await post({ id: row.id, action, ...extra })
      if (err) return setError(err)
      router.refresh()
    } catch {
      setError('Network error. Please try again.')
    } finally {
      setBusy(false)
    }
  }
  function flag() {
    const note = window.prompt('Why flag it? (stays open with this note)', row.note || '')
    if (note && note.trim()) send('flag', { note: note.trim() })
  }

  const open = row.status === 'pending' || row.status === 'flagged'
  const btn = 'rounded-md px-2.5 py-1 text-xs font-semibold disabled:opacity-50'
  return (
    <tr className="align-top">
      <td className="py-3 pl-3">
        {open && <input type="checkbox" checked={selected} onChange={() => onToggle(row.id)} aria-label={`Select ${row.sku}`} className="h-4 w-4 rounded border-gray-300" />}
      </td>
      <td className="px-3 py-3">
        <div className="font-mono text-xs font-semibold text-gray-900">{row.sku}</div>
        <div className="mt-0.5 max-w-xs text-xs text-gray-600">{row.product?.name ?? '(not in the catalog)'}</div>
        {row.product?.manually_hidden && <div className="mt-0.5 text-xs text-gray-500">hidden in the catalog</div>}
      </td>
      <td className="px-3 py-3 text-xs font-semibold text-gray-700">{KIND_LABEL[row.kind]}</td>
      <td className="px-3 py-3 text-xs text-gray-700">
        {row.kind === 'price' ? (
          <span className="tabular-nums">{money(row.old_case_cents)} → <span className="font-semibold text-gray-900">{money(row.new_case_cents)}</span></span>
        ) : (
          <div className="max-w-sm">
            {row.old_value && <div className="text-gray-500 line-through">{row.old_value}</div>}
            <div className="text-gray-900">{row.new_value}</div>
          </div>
        )}
        <div className="mt-1 text-gray-500">{new Date(row.detected_at).toLocaleDateString()}</div>
      </td>
      <td className="px-3 py-3"><Effect row={row} multipliers={multipliers} /></td>
      <td className="px-3 py-3">
        {open ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {row.kind === 'new_item' && !row.product ? (
                <a href={`/admin/new-products?skus=${encodeURIComponent(row.sku)}`} className={`${btn} bg-green-700 text-white hover:bg-green-800`}>
                  Create →
                </a>
              ) : (
                <button onClick={() => send('approve')} disabled={busy || (row.kind === 'price' && !canWrite(row))} className={`${btn} bg-green-700 text-white hover:bg-green-800`}>
                  {busy ? '…' : row.kind === 'price' ? 'Approve' : 'Mark reviewed'}
                </button>
              )}
              <button onClick={() => send('skip')} disabled={busy} className={`${btn} border border-gray-300 bg-white text-gray-600 hover:bg-gray-50`}>Skip</button>
              {row.status === 'pending' && (
                <button onClick={flag} disabled={busy} className={`${btn} border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100`}>Flag</button>
              )}
            </div>
            {row.note && <div className="text-xs text-amber-800">Note: {row.note}</div>}
            {error && <div className="text-xs text-red-600">{error}</div>}
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${row.status === 'approved' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                {row.status === 'approved' ? 'Approved' : 'Skipped'}
              </span>
              {row.status === 'skipped' && (
                <button onClick={() => send('reopen')} disabled={busy} className="text-xs text-red-600 hover:underline disabled:opacity-50">Reopen</button>
              )}
            </div>
            {row.result && <div className="max-w-xs text-xs text-gray-500">{row.result}</div>}
            {row.note && <div className="max-w-xs text-xs text-gray-500">Note: {row.note}</div>}
            {error && <div className="text-xs text-red-600">{error}</div>}
          </div>
        )}
      </td>
    </tr>
  )
}

// Approves the price rows on screen one by one through the same route as the
// Approve button (audit row first, Erply tiers, Erply retail read back, then
// the catalog), so each gets its own audit row and a failure stops only that row.
function ApproveAll({ rows }: { rows: ChangeRow[] }) {
  const router = useRouter()
  const ready = rows.filter((r) => r.status === 'pending' && canWrite(r))
  const [progress, setProgress] = useState<{ done: number; failed: string[] } | null>(null)
  const running = progress != null && progress.done + progress.failed.length < ready.length

  async function run() {
    if (!window.confirm(`Approve ${ready.length} price change${ready.length === 1 ? '' : 's'}?\n\nEach writes Erply (tier price lists and retail) and the catalog from the new QuickBooks case price.`)) return
    let done = 0
    const failed: string[] = []
    setProgress({ done, failed })
    for (const r of ready) {
      try {
        const err = await post({ id: r.id, action: 'approve' })
        if (err) failed.push(`${r.sku}: ${err}`)
        else done++
      } catch {
        failed.push(`${r.sku}: network error`)
      }
      setProgress({ done, failed: [...failed] })
    }
    router.refresh()
  }

  if (ready.length === 0 && !progress) return null
  return (
    <div className="ml-auto flex flex-col items-end gap-1">
      <button onClick={run} disabled={running || ready.length === 0} className="rounded-md bg-green-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50">
        {running ? `Approving ${progress!.done + progress!.failed.length} of ${ready.length}…` : `Approve all ${ready.length} price changes`}
      </button>
      {progress && !running && (
        <div className="text-xs text-gray-600">
          Approved {progress.done}.{progress.failed.length > 0 && ` ${progress.failed.length} not approved:`}
          {progress.failed.map((f) => <div key={f} className="text-red-600">{f}</div>)}
        </div>
      )}
    </div>
  )
}

// Skips the ticked rows one by one through the same route as the Skip button
// (each guarded on its status), with one optional note for all of them. A
// skipped new item never comes back: the item pull only raises "New item" the
// first time it sees an item.
function SkipSelected({ rows, onDone }: { rows: ChangeRow[]; onDone: () => void }) {
  const router = useRouter()
  const [progress, setProgress] = useState<{ done: number; failed: string[]; of: number } | null>(null)
  const running = progress != null && progress.done + progress.failed.length < progress.of

  async function run() {
    const note = window.prompt(`Skip ${rows.length} row${rows.length === 1 ? '' : 's'}?\n\nOptional note (e.g. why), saved on each. Skipped rows can be reopened from the Skipped tab.`, '')
    if (note === null) return
    let done = 0
    const failed: string[] = []
    setProgress({ done, failed, of: rows.length })
    for (const r of rows) {
      try {
        const err = await post({ id: r.id, action: 'skip', ...(note.trim() ? { note: note.trim() } : {}) })
        if (err) failed.push(`${r.sku}: ${err}`)
        else done++
      } catch {
        failed.push(`${r.sku}: network error`)
      }
      setProgress({ done, failed: [...failed], of: rows.length })
    }
    onDone()
    router.refresh()
  }

  return (
    <div className="flex flex-col gap-1">
      <button onClick={run} disabled={running || rows.length === 0} className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
        {running ? `Skipping ${progress!.done + progress!.failed.length} of ${progress!.of}…` : `Skip selected (${rows.length})`}
      </button>
      {progress && !running && (
        <div className="text-xs text-gray-600">
          Skipped {progress.done}.{progress.failed.length > 0 && ` ${progress.failed.length} not skipped:`}
          {progress.failed.map((f) => <div key={f} className="text-red-600">{f}</div>)}
        </div>
      )}
    </div>
  )
}

export default function QbChangesTable({ rows, multipliers }: { rows: ChangeRow[]; multipliers: Record<string, number> }) {
  const [view, setViewRaw] = useState<QbChangeStatus>('pending')
  const [kind, setKindRaw] = useState<'all' | QbChangeKind>('all')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  // A new tab or filter starts with nothing ticked, so a skip only touches rows on screen.
  const setView = (v: QbChangeStatus) => { setViewRaw(v); setPicked(new Set()) }
  const setKind = (k: 'all' | QbChangeKind) => { setKindRaw(k); setPicked(new Set()) }
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const counts = useMemo(() => {
    const c = { pending: 0, flagged: 0, approved: 0, skipped: 0 } as Record<QbChangeStatus, number>
    for (const r of rows) c[r.status]++
    return c
  }, [rows])
  const shown = rows.filter((r) => r.status === view && (kind === 'all' || r.kind === kind))
  const openShown = shown.filter((r) => r.status === 'pending' || r.status === 'flagged')
  const pickedRows = openShown.filter((r) => picked.has(r.id))
  const allPicked = openShown.length > 0 && pickedRows.length === openShown.length

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {(['pending', 'flagged', 'approved', 'skipped'] as const).map((v) => (
          <button
            key={v}
            onClick={() => setView(v)}
            className={'rounded-md px-3 py-1.5 text-sm font-semibold ' + (view === v ? 'bg-red-600 text-white' : 'border border-gray-300 bg-white text-gray-700 hover:bg-gray-50')}
          >
            {v === 'pending' ? 'To decide' : v[0].toUpperCase() + v.slice(1)} ({counts[v]})
          </button>
        ))}
        <select aria-label="Filter by change type" value={kind} onChange={(e) => setKind(e.target.value as 'all' | QbChangeKind)} className="ml-2 rounded-md border border-gray-300 bg-white py-1.5 pl-2 pr-7 text-sm text-gray-900">
          <option value="all">All changes</option>
          {(Object.keys(KIND_LABEL) as QbChangeKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
        {view === 'pending' && <ApproveAll key={kind} rows={shown} />}
        {view === 'pending' && (() => {
          const fresh = shown.filter((r) => r.kind === 'new_item' && !r.product).slice(0, 100)
          return fresh.length > 1 ? (
            <a href={`/admin/new-products?skus=${encodeURIComponent(fresh.map((r) => r.sku).join(','))}`} className="rounded-md bg-green-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-800">
              Create all {fresh.length} new items →
            </a>
          ) : null
        })()}
        {(view === 'pending' || view === 'flagged') && <SkipSelected key={`${view}|${kind}`} rows={pickedRows} onDone={() => setPicked(new Set())} />}
      </div>
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="w-full text-left">
          <thead className="border-b border-gray-200 bg-gray-50 text-xs font-semibold uppercase tracking-wide text-gray-500">
            <tr>
              <th className="py-3 pl-3">
                {openShown.length > 0 && (
                  <input
                    type="checkbox"
                    checked={allPicked}
                    onChange={() => setPicked(allPicked ? new Set() : new Set(openShown.map((r) => r.id)))}
                    aria-label="Select all rows shown"
                    className="h-4 w-4 rounded border-gray-300"
                  />
                )}
              </th>
              <th className="px-3 py-3">Product</th>
              <th className="px-3 py-3">Change</th>
              <th className="px-3 py-3">QuickBooks</th>
              <th className="px-3 py-3">Approving sets</th>
              <th className="px-3 py-3">Decision</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {shown.map((r) => <Row key={r.id} row={r} multipliers={multipliers} selected={picked.has(r.id)} onToggle={toggle} />)}
            {shown.length === 0 && <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-gray-500">Nothing here.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
