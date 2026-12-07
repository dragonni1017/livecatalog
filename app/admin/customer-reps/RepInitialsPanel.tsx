'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

export interface InitialsRow { initials: string; customers: number; repEmail: string | null }

// QuickBooks' Rep field holds initials; this maps each one to a rep account
// (qb_rep_map, migration 0101). Saved on change.
export default function RepInitialsPanel({ summary, reps }: { summary: InitialsRow[]; reps: string[] }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  async function save(initials: string, repEmail: string) {
    setBusy(initials); setError(null); setSaved(null)
    try {
      const res = await fetch('/admin/api/customer-reps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'map', initials, repEmail: repEmail || null }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not save.')
      setSaved(repEmail ? `QuickBooks rep ${initials} is now ${repEmail}.` : `QuickBooks rep ${initials} is no longer mapped.`)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <section aria-labelledby="initials-heading" className="mt-6 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <h2 id="initials-heading" className="text-base font-semibold text-gray-900">QuickBooks Rep field → rep account</h2>
      <p className="mt-1 text-sm text-gray-600">
        QuickBooks stores each customer&apos;s rep as initials. Pick the rep account for each; their customers follow
        automatically (unless a rep is set for a customer below).
      </p>
      {summary.length === 0 ? (
        <p className="mt-3 text-sm text-gray-600">
          No QuickBooks Rep values yet. Run a customer pull on{' '}
          <a href="/admin/quickbooks/customers" className="font-medium text-red-700 underline">QuickBooks → Customers</a> to read them in.
        </p>
      ) : (
        <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {summary.map((s) => (
            <li key={s.initials} className="flex items-center gap-2 text-sm">
              <label htmlFor={`map-${s.initials}`} className="w-28 shrink-0">
                <span className="font-mono font-semibold text-gray-900">{s.initials}</span>
                <span className="block text-xs text-gray-600">{s.customers.toLocaleString()} customer{s.customers === 1 ? '' : 's'}</span>
              </label>
              <select
                id={`map-${s.initials}`}
                defaultValue={s.repEmail ?? ''}
                disabled={busy !== null}
                onChange={(e) => save(s.initials, e.target.value)}
                className="min-w-0 flex-1 rounded-md border border-gray-300 bg-white px-2 py-1.5 disabled:opacity-50"
              >
                <option value="">Not mapped</option>
                {s.repEmail && !reps.includes(s.repEmail) && <option value={s.repEmail}>{s.repEmail} (not an active rep)</option>}
                {reps.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </li>
          ))}
        </ul>
      )}
      {saved && <p className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800" role="status">{saved}</p>}
      {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>}
    </section>
  )
}
