'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { readApiError, TRANSPORT_ERROR } from '@/lib/admin-fetch'
import { proposedName, type CreateRow, type LookupRow } from '@/lib/new-product-proposal'

// /admin/new-products: paste SKUs (optionally with a scanned barcode), review
// what the app proposes for each, fix anything, and create them all at once
// in Erply + the catalog (hidden, $0, needs photo). The proposals come from
// QuickBooks, past container lists and neighbouring SKUs
// (lib/new-product-proposal.ts); nothing is written until "Create".

interface EditRow {
  include: boolean
  descriptor: string
  piecesPerPack: string
  boxesPerCase: string
  soldBy: 'piece' | 'pack'
  category: string
  barcode: string
  caseLengthIn: string
  caseWidthIn: string
  caseHeightIn: string
  caseWeightLb: string
}

/** Products per create request: each is several Erply calls (~2-8 s). */
const CREATE_BATCH = 10

const num = (s: string) => (s.trim() === '' ? null : Number(s))
const str = (n: number | null | undefined) => (n == null ? '' : String(n))

export default function NewProductsByList({ initialText = '' }: { initialText?: string }) {
  const [text, setText] = useState(initialText)
  const [rows, setRows] = useState<LookupRow[]>([])
  const [edits, setEdits] = useState<Record<string, EditRow>>({})
  const [categories, setCategories] = useState<string[]>([])
  const [busy, setBusy] = useState<'lookup' | 'create' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<{ sku: string; ok: boolean; message: string }[] | null>(null)
  const [progress, setProgress] = useState<string | null>(null)

  async function lookup(source: string = text) {
    setBusy('lookup')
    setError(null)
    setResults(null)
    try {
      const res = await fetch('/admin/api/new-products/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: source }),
      })
      const problem = await readApiError(res, 'Lookup failed')
      if (problem) return setError(problem)
      const json = (await res.json()) as { rows: LookupRow[]; categories: string[]; erplyConfigured: boolean }
      if (!json.erplyConfigured) setError('Erply is not configured here: existing Erply products cannot be detected, and nothing can be created.')
      setRows(json.rows)
      setCategories(json.categories)
      const next: Record<string, EditRow> = {}
      for (const r of json.rows) {
        if (!r.proposal) continue
        const p = r.proposal
        next[r.sku] = {
          include: Boolean(p.name && p.category && !r.barcodeTakenBy),
          descriptor: p.descriptor,
          piecesPerPack: str(p.piecesPerPack),
          boxesPerCase: str(p.boxesPerCase),
          soldBy: p.soldBy,
          category: p.category ?? '',
          barcode: p.barcode ?? '',
          caseLengthIn: str(p.caseLengthIn),
          caseWidthIn: str(p.caseWidthIn),
          caseHeightIn: str(p.caseHeightIn),
          caseWeightLb: str(p.caseWeightLb),
        }
      }
      setEdits(next)
    } catch {
      setError(TRANSPORT_ERROR)
    } finally {
      setBusy(null)
    }
  }

  // Arrived with ?skus= (the Create buttons on /admin/quickbooks-changes):
  // look them up once, as if Look up had been pressed.
  const autoLooked = useRef(false)
  useEffect(() => {
    if (!initialText || autoLooked.current) return
    autoLooked.current = true
    void lookup(initialText)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, [initialText])

  const toCreate: CreateRow[] = useMemo(
    () =>
      Object.entries(edits)
        .filter(([, e]) => e.include)
        .map(([sku, e]) => ({
          sku,
          descriptor: e.descriptor,
          piecesPerPack: Number(e.piecesPerPack),
          boxesPerCase: Number(e.boxesPerCase),
          soldBy: e.soldBy,
          category: e.category,
          barcode: e.barcode.replace(/\D/g, '') || null,
          caseLengthIn: num(e.caseLengthIn),
          caseWidthIn: num(e.caseWidthIn),
          caseHeightIn: num(e.caseHeightIn),
          caseWeightLb: num(e.caseWeightLb),
        })),
    [edits],
  )

  // One request for a big selection ran past the 300 s server limit
  // (2026-12-16): check the whole selection once, then create in batches.
  async function create() {
    if (!window.confirm(`Create ${toCreate.length} product(s) in Erply and the catalog? They start hidden at $0, flagged for a photo.`)) return
    setBusy('create')
    setError(null)
    setResults(null)
    const post = (body: unknown) =>
      fetch('/admin/api/new-products/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const all: { sku: string; ok: boolean; message: string }[] = []
    try {
      setProgress(`Checking ${toCreate.length} product(s)…`)
      const check = await post({ rows: toCreate, checkOnly: true })
      const checkProblem = await readApiError(check, 'Check failed')
      if (checkProblem) return setError(checkProblem)
      for (let i = 0; i < toCreate.length; i += CREATE_BATCH) {
        setProgress(`Creating ${Math.min(i + CREATE_BATCH, toCreate.length)} of ${toCreate.length}…`)
        const res = await post({ rows: toCreate.slice(i, i + CREATE_BATCH) })
        const problem = await readApiError(res, 'Create failed')
        if (problem) {
          setError(`Stopped after ${all.filter((r) => r.ok).length} created: ${problem}`)
          break
        }
        const json = (await res.json()) as { results: { sku: string; ok: boolean; message: string }[] }
        all.push(...json.results)
        setResults([...all])
        const done = new Set(json.results.filter((r) => r.ok).map((r) => r.sku))
        setEdits((prev) => Object.fromEntries(Object.entries(prev).filter(([sku]) => !done.has(sku))))
      }
    } catch {
      setError(`${TRANSPORT_ERROR}${all.length ? ` ${all.filter((r) => r.ok).length} were created before this; look them up again before retrying.` : ''}`)
    } finally {
      setBusy(null)
      setProgress(null)
    }
  }

  const set = (sku: string, patch: Partial<EditRow>) => setEdits((prev) => ({ ...prev, [sku]: { ...prev[sku], ...patch } }))
  const input = 'rounded border border-gray-200 px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900'

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
        <label htmlFor="np-skus" className="block text-sm font-medium text-gray-900">
          SKUs, one per line — optionally followed by the barcode (paste from a sheet, or scan)
        </label>
        <textarea
          id="np-skus"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={6}
          placeholder={'K229497\t737879106860\nS162826\nT642240'}
          className="mt-2 w-full rounded-lg border border-gray-200 p-3 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
        />
        <button
          type="button"
          onClick={() => lookup()}
          disabled={busy !== null || !text.trim()}
          className="mt-3 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50"
        >
          {busy === 'lookup' ? 'Looking up…' : 'Look up'}
        </button>
      </div>

      {error && <p className="whitespace-pre-line rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</p>}

      {results && (
        <div className="rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm">
          <p className="font-medium text-gray-900">
            Created {results.filter((r) => r.ok).length} of {results.length}. Next: add photos on{' '}
            <Link href="/admin/cleanup" className="underline">Cleanup → Needs photo</Link>, set prices in Erply, then unhide on{' '}
            <Link href="/admin/cleanup?issue=pricing" className="underline">Needs pricing</Link>.
          </p>
          <ul className="mt-2 space-y-1">
            {results.map((r) => (
              <li key={r.sku} className={r.ok ? 'text-green-700' : 'text-red-700'}>
                <span className="font-mono">{r.sku}</span>: {r.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50 text-left text-xs font-medium uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-3 py-2">Create</th>
                <th className="px-3 py-2">SKU</th>
                <th className="px-3 py-2">Name and pack size</th>
                <th className="px-3 py-2">Category</th>
                <th className="px-3 py-2">Barcode</th>
                <th className="px-3 py-2">Carton L × W × H in, lb</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((r) => {
                const e = edits[r.sku]
                if (!r.proposal || !e) {
                  return (
                    <tr key={r.sku} className="bg-gray-50 text-gray-500">
                      <td className="px-3 py-2">—</td>
                      <td className="px-3 py-2 font-mono text-xs">{r.sku}</td>
                      <td className="px-3 py-2" colSpan={4}>
                        {r.status === 'in-catalog'
                          ? `Already in the catalog: ${r.existingName}`
                          : r.status === 'in-erply'
                            ? `Already in Erply ("${r.existingName}"); the nightly sync adds it to the catalog.`
                            : 'Created.'}
                      </td>
                    </tr>
                  )
                }
                const name = proposedName({
                  descriptor: e.descriptor,
                  piecesPerPack: Number(e.piecesPerPack) || null,
                  boxesPerCase: Number(e.boxesPerCase) || null,
                  soldBy: e.soldBy,
                })
                return (
                  <tr key={r.sku} className="align-top">
                    <td className="px-3 py-2">
                      <input type="checkbox" checked={e.include} onChange={(ev) => set(r.sku, { include: ev.target.checked })} aria-label={`Create ${r.sku}`} />
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-gray-700 whitespace-nowrap">
                      {r.sku}
                      {r.proposal.qbPrice != null && <div className="mt-1 text-gray-500">QB ${r.proposal.qbPrice.toFixed(2)}</div>}
                    </td>
                    <td className="px-3 py-2">
                      <input value={e.descriptor} onChange={(ev) => set(r.sku, { descriptor: ev.target.value })} className={`${input} w-72`} aria-label="Name" />
                      <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-gray-600">
                        <input value={e.piecesPerPack} onChange={(ev) => set(r.sku, { piecesPerPack: ev.target.value })} className={`${input} w-14`} inputMode="numeric" aria-label="Pieces per pack" />
                        /pk
                        <input value={e.boxesPerCase} onChange={(ev) => set(r.sku, { boxesPerCase: ev.target.value })} className={`${input} w-16`} inputMode="numeric" aria-label="Packs per case" />
                        bx/cs
                        <select value={e.soldBy} onChange={(ev) => set(r.sku, { soldBy: ev.target.value as 'piece' | 'pack' })} className={input} aria-label="Sold by">
                          <option value="piece">sold by the piece</option>
                          <option value="pack">sold by the pack</option>
                        </select>
                      </div>
                      <div className={`mt-1 text-xs ${name ? 'text-gray-900' : 'text-red-700'}`}>{name ?? 'Needs a name and pack size'}</div>
                      <ul className="mt-1 list-disc pl-4 text-xs text-gray-500">
                        {r.proposal.notes.map((n) => <li key={n}>{n}</li>)}
                      </ul>
                    </td>
                    <td className="px-3 py-2">
                      <select value={e.category} onChange={(ev) => set(r.sku, { category: ev.target.value })} className={input} aria-label="Category">
                        <option value="">Pick…</option>
                        {categories.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </td>
                    <td className="px-3 py-2">
                      <input value={e.barcode} onChange={(ev) => set(r.sku, { barcode: ev.target.value })} className={`${input} w-36 font-mono`} inputMode="numeric" aria-label="Barcode" />
                      {r.barcodeTakenBy && <div className="mt-1 text-xs text-red-700">Already on {r.barcodeTakenBy}</div>}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {(['caseLengthIn', 'caseWidthIn', 'caseHeightIn', 'caseWeightLb'] as const).map((k) => (
                        <input key={k} value={e[k]} onChange={(ev) => set(r.sku, { [k]: ev.target.value })} className={`${input} mr-1 w-14`} inputMode="decimal" aria-label={k} />
                      ))}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {Object.keys(edits).length > 0 && (
        <button
          type="button"
          onClick={create}
          disabled={busy !== null || toCreate.length === 0}
          className="rounded-lg bg-green-700 px-4 py-2 text-sm font-medium text-white hover:bg-green-800 disabled:opacity-50"
        >
          {busy === 'create' ? progress ?? 'Creating…' : `Create ${toCreate.length} product${toCreate.length === 1 ? '' : 's'}`}
        </button>
      )}
    </div>
  )
}
