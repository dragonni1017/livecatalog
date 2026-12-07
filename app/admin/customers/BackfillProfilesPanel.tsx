'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { PlannedProfile } from '@/lib/profile-backfill'

interface Plan {
  create: PlannedProfile[]
  alreadyHaveProfile: number
  skipped: { email: string; why: string }[]
  erplyLoaded: boolean
}

// "Create profiles for registered accounts" (lib/profile-backfill.ts): preview
// first, untick anyone you don't want, then create. Existing profiles are
// never changed.
export default function BackfillProfilesPanel({ tierLabels }: { tierLabels: Record<string, string> }) {
  const router = useRouter()
  const [plan, setPlan] = useState<Plan | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  async function preview() {
    setBusy(true); setError(null); setDone(null)
    try {
      const res = await fetch('/admin/api/customers/backfill')
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Could not build the list.')
      setPlan(json)
      setPicked(new Set((json as Plan).create.map((p) => p.email)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not build the list.')
    } finally {
      setBusy(false)
    }
  }

  async function create() {
    if (!plan || picked.size === 0) return
    setBusy(true); setError(null)
    try {
      const res = await fetch('/admin/api/customers/backfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emails: [...picked] }),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Could not create the profiles.')
      setDone(`Created ${json.created} profile${json.created === 1 ? '' : 's'}.`)
      setPlan(null)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the profiles.')
    } finally {
      setBusy(false)
    }
  }

  const toggle = (email: string) =>
    setPicked((s) => {
      const n = new Set(s)
      if (n.has(email)) n.delete(email)
      else n.add(email)
      return n
    })

  return (
    <section aria-labelledby="backfill-heading" className="mb-6 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <h2 id="backfill-heading" className="text-base font-semibold text-gray-900">Create profiles for registered accounts</h2>
      <p className="mt-1 text-sm text-gray-600">
        Customers who signed up on the website but have no profile get no tier pricing. This makes one profile per such
        account: the tier is copied from their Erply customer group, the sales rep from whoever owns their latest order.
        Existing profiles are never changed.
      </p>
      {!plan && (
        <button
          type="button"
          onClick={preview}
          disabled={busy}
          className="mt-3 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          {busy ? 'Checking…' : 'Preview'}
        </button>
      )}
      {done && <p className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800" role="status">{done}</p>}
      {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>}

      {plan && (
        <div className="mt-4">
          {!plan.erplyLoaded && (
            <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              The Erply customer list hasn&apos;t been loaded, so every tier below is None. Click{' '}
              <a href="/admin/customer-tiers" className="font-medium underline">Refresh from Erply</a> on Customer tiers first, then preview again.
            </p>
          )}
          <p className="mb-2 text-sm text-gray-700">
            {plan.create.length} account{plan.create.length === 1 ? '' : 's'} without a profile · {plan.alreadyHaveProfile} already have one
            {plan.skipped.length > 0 && ` · ${plan.skipped.length} skipped`}
          </p>
          {plan.create.length > 0 && (
            <div className="max-h-96 overflow-auto rounded-lg border border-gray-200">
              <table className="w-full text-sm">
                <caption className="sr-only">Profiles that would be created</caption>
                <thead className="sticky top-0 bg-gray-50 text-left text-xs text-gray-600">
                  <tr>
                    <th className="px-3 py-2"><span className="sr-only">Create</span></th>
                    <th className="px-3 py-2">Email</th>
                    <th className="px-3 py-2">Name / company</th>
                    <th className="px-3 py-2">Tier</th>
                    <th className="px-3 py-2">Sales rep</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {plan.create.map((p) => (
                    <tr key={p.email}>
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={picked.has(p.email)}
                          onChange={() => toggle(p.email)}
                          aria-label={`Create a profile for ${p.email}`}
                          className="h-4 w-4 rounded border-gray-300"
                        />
                      </td>
                      <td className="px-3 py-2 text-gray-900">{p.email}</td>
                      <td className="px-3 py-2 text-gray-700">{[p.name, p.company].filter(Boolean).join(' · ') || '—'}</td>
                      <td className="px-3 py-2">
                        <span className="font-medium text-gray-900">{p.price_tier_code ? tierLabels[p.price_tier_code] ?? p.price_tier_code : 'None'}</span>
                        <span className="block text-xs text-gray-500">{p.tier_note}</span>
                      </td>
                      <td className="px-3 py-2">
                        <span className="text-gray-900">{p.assigned_rep_email ?? 'None'}</span>
                        <span className="block text-xs text-gray-500">{p.rep_note}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {plan.skipped.length > 0 && (
            <details className="mt-2 text-xs text-gray-600">
              <summary className="cursor-pointer">Skipped ({plan.skipped.length})</summary>
              <ul className="mt-1 list-disc pl-5">{plan.skipped.map((s) => <li key={s.email}>{s.email}: {s.why}</li>)}</ul>
            </details>
          )}
          <div className="mt-3 flex items-center gap-3">
            <button
              type="button"
              onClick={create}
              disabled={busy || picked.size === 0}
              className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
            >
              {busy ? 'Creating…' : `Create ${picked.size} profile${picked.size === 1 ? '' : 's'}`}
            </button>
            <button type="button" onClick={() => setPlan(null)} disabled={busy} className="text-sm text-gray-600 hover:text-gray-800">
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
