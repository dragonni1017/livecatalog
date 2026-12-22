'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'
import type { CountTarget } from '@/lib/stock-count'

export interface CountTargetOption { id: string; label: string; products: number }
/** A bin or category (progress), or a planned session (lib/count-plan.ts) with its product list and a line of detail. */
export interface CountSuggestion { kind: 'bin' | 'category' | 'session'; id: string; label: string; uncounted: number; productIds?: string[]; detail?: string }

// Start a count: scan a bin label (the scanner types the code + Enter), pick a
// bin, or pick a category (its products with no bin yet).
export default function StockCountStart({ bins, categories, next = [], planned = false }: { bins: CountTargetOption[]; categories: CountTargetOption[]; next?: CountSuggestion[]; planned?: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [binCode, setBinCode] = useState('')

  async function start(target: CountTarget) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/admin/api/stock-count', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(target) })
      const err = await readApiError(res, 'Could not start the count.')
      if (err) { setBusy(false); return setError(err) }
      const { id } = (await res.json()) as { id: string }
      router.push(`/admin/count/${id}`)
      // Success: stay busy while the next page opens.
    } catch {
      setError('Network error. Please try again.')
      setBusy(false)
    }
  }

  function scanBin(e: React.FormEvent) {
    e.preventDefault()
    // Leading zeros and case don't matter on a bin label (same as lib/pick-bins.ts binCodeKey).
    const key = (s: string) => s.trim().toUpperCase().split('-').map((p) => p.replace(/^0+(?=\d)/, '')).join('-')
    const hit = bins.find((b) => key(b.label) === key(binCode))
    if (!hit) return setError(`No bin "${binCode.trim()}" with products assigned.`)
    void start({ binId: hit.id })
  }

  const field = 'w-full rounded-lg border border-gray-300 bg-white px-3 py-3 text-base text-gray-900'
  return (
    <section className="mt-6 space-y-5">
      {next.length > 0 && (
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500">Count next</h2>
          <p className="mt-0.5 text-xs text-gray-500">
            {planned
              ? <>Sessions that put the most sales on known stock. <Link href="/admin/count/plan" className="font-medium text-red-700 underline">See the full plan</Link></>
              : 'Most uncounted or out-of-date products, best sellers first.'}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {next.map((n) => (
              <button
                key={`${n.kind}:${n.id}`} type="button" disabled={busy}
                onClick={() => void start(n.kind === 'session' ? { productIds: n.productIds ?? [], label: n.label } : n.kind === 'bin' ? { binId: n.id } : { categoryId: n.id })}
                className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-left text-sm hover:bg-gray-50 disabled:opacity-50"
              >
                <span className={`font-semibold text-gray-900 ${n.kind === 'bin' ? 'font-mono' : ''}`}>{n.label}</span>
                <span className="block text-xs text-gray-500">{n.detail ?? `${n.uncounted} to count${n.kind === 'category' ? ' (no bin)' : ''}`}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500">Start a count</h2>
      {bins.length > 0 ? (
        <>
          <form onSubmit={scanBin}>
            <label htmlFor="bin-scan" className="text-sm font-medium text-gray-800">Scan a bin label</label>
            <input id="bin-scan" autoFocus value={binCode} onChange={(e) => setBinCode(e.target.value)} placeholder="e.g. 1314-08-1" className={`${field} mt-1 font-mono`} autoComplete="off" />
          </form>
          <div>
            <label htmlFor="bin-pick" className="text-sm font-medium text-gray-800">or pick a bin</label>
            <select id="bin-pick" disabled={busy} defaultValue="" onChange={(e) => e.target.value && void start({ binId: e.target.value })} className={`${field} mt-1`}>
              <option value="">Choose a bin…</option>
              {bins.map((b) => <option key={b.id} value={b.id}>{b.label} ({b.products})</option>)}
            </select>
          </div>
        </>
      ) : (
        <p className="rounded-md bg-gray-100 px-3 py-2 text-sm text-gray-600">
          No products are assigned to bins yet (<a href="/admin/bins/assign" className="underline">Assign products to bins</a>). Count by category meanwhile.
        </p>
      )}
      <div>
        <label htmlFor="cat-pick" className="text-sm font-medium text-gray-800">{bins.length ? 'or a category (products with no bin)' : 'Pick a category'}</label>
        <select id="cat-pick" disabled={busy} defaultValue="" onChange={(e) => e.target.value && void start({ categoryId: e.target.value })} className={`${field} mt-1`}>
          <option value="">Choose a category…</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.label} ({c.products})</option>)}
        </select>
      </div>
      {busy && <p className="text-sm text-gray-600">Opening the count and reading Erply stock…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </section>
  )
}
