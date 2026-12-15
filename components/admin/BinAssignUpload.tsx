'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import * as XLSX from 'xlsx'
import { rowsFromSheet, type BinPlan } from '@/lib/pick-bins'

/**
 * /admin/bins/assign: pick the warehouse's SKU-to-bin sheet (.xlsx, .xls or
 * .csv), preview what would change, then apply. The sheet is read here; the
 * server matches it against products and bins (lib/pick-bins.ts).
 */
export default function BinAssignUpload() {
  const router = useRouter()
  const fileRef = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState('')
  const [rows, setRows] = useState<{ sku: string; bin: string }[] | null>(null)
  const [plan, setPlan] = useState<BinPlan | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  async function send(apply: boolean, theRows = rows) {
    if (!theRows) return
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/admin/api/bins/assign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows: theRows, apply }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'Something went wrong')
      if (apply) {
        const ok = d.verified === d.applied
        setMsg({ ok, text: ok ? `Saved ${d.applied} pick bins (checked).` : `Saved ${d.applied}, but only ${d.verified} read back as changed. Upload the sheet again to see what's left.` })
        setPlan(null)
        setRows(null)
        setFileName('')
        if (fileRef.current) fileRef.current.value = ''
        router.refresh()
      } else {
        setPlan(d.plan)
      }
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Something went wrong' })
    } finally {
      setBusy(false)
    }
  }

  async function onFile(file: File | undefined) {
    setPlan(null)
    setMsg(null)
    if (!file) return
    setFileName(file.name)
    try {
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
      // raw: false keeps codes as shown ("0708-09-1"), not as numbers.
      const records = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]], { raw: false, defval: '' })
      const parsed = rowsFromSheet(records)
      if ('error' in parsed) {
        setRows(null)
        setMsg({ ok: false, text: parsed.error })
        return
      }
      setRows(parsed.rows)
      await send(false, parsed.rows)
    } catch {
      setRows(null)
      setMsg({ ok: false, text: 'Couldn’t read that file. Save it as .xlsx or .csv and try again.' })
    }
  }

  const problems = plan
    ? [
        plan.unknownSkus.length > 0 && { label: 'SKUs not in the catalog', items: plan.unknownSkus },
        plan.unknownBins.length > 0 && { label: 'Bin codes that don’t exist', items: plan.unknownBins.map((b) => `${b.sku} → ${b.bin}`) },
        plan.archivedBins.length > 0 && { label: 'Bins Erply has archived', items: plan.archivedBins.map((b) => `${b.sku} → ${b.bin}`) },
        plan.conflicts.length > 0 && { label: 'SKUs listed with more than one bin', items: plan.conflicts.map((c) => `${c.sku}: ${c.bins.join(', ')}`) },
      ].filter((x): x is { label: string; items: string[] } => !!x)
    : []

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <label className="block text-sm font-medium text-gray-800">
        Spreadsheet (.xlsx, .xls or .csv)
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          onChange={(e) => onFile(e.target.files?.[0])}
          className="mt-1 block text-sm text-gray-700 file:mr-3 file:rounded-md file:border-0 file:bg-gray-900 file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-white hover:file:bg-gray-700"
        />
      </label>
      {busy && !plan && <p className="mt-3 text-sm text-gray-600" role="status">Checking {fileName}…</p>}

      {plan && (
        <div className="mt-4 space-y-3 text-sm">
          <p className="text-gray-800">
            <span className="font-semibold">{plan.changes.length.toLocaleString()}</span> to assign or move ·{' '}
            {plan.unchanged.toLocaleString()} already in that bin
            {plan.blank > 0 && <> · {plan.blank} blank rows skipped</>}
            {plan.repadded > 0 && <> · {plan.repadded} bin codes matched after restoring leading zeros</>}
          </p>
          {plan.changes.length > 0 && (
            <details>
              <summary className="cursor-pointer text-gray-700">Show the changes</summary>
              <ul className="mt-1 max-h-64 overflow-auto font-mono text-xs text-gray-700">
                {plan.changes.map((c) => (
                  <li key={c.productId}>{c.sku}: {c.from ?? '(none)'} → {c.to}</li>
                ))}
              </ul>
            </details>
          )}
          {problems.map((p) => (
            <details key={p.label} className="rounded-md bg-amber-50 px-3 py-2 text-amber-900" open={p.items.length <= 10}>
              <summary className="cursor-pointer font-medium">{p.items.length} {p.label} (not assigned)</summary>
              <ul className="mt-1 max-h-48 overflow-auto font-mono text-xs">
                {p.items.map((it) => <li key={it}>{it}</li>)}
              </ul>
            </details>
          ))}
          <button
            type="button"
            onClick={() => send(true)}
            disabled={busy || plan.changes.length === 0}
            className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
          >
            {busy ? 'Saving…' : `Save ${plan.changes.length.toLocaleString()} pick bins`}
          </button>
        </div>
      )}
      {msg && <p role="status" className={`mt-3 text-sm ${msg.ok ? 'text-green-700' : 'text-red-700'}`}>{msg.text}</p>}
    </div>
  )
}
