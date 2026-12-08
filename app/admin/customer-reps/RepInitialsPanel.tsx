'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { RepSuggestion } from '@/lib/rep-code-suggestions'
import type { RepCodeAnswer } from '@/lib/rep-code-questions'

export interface InitialsRow { initials: string; customers: number; repEmail: string | null }

const loginName = (email: string) => email.split('@')[0]

// QuickBooks' Rep field holds initials; this maps each one to a rep account
// (qb_rep_map, migration 0101). Saved on change. Unmapped codes may carry a
// suggestion (lib/rep-code-suggestions.ts) with its reason; nothing is saved
// until Use (or Use all) is clicked. Reps can also say which code is theirs
// (/rep, migration 0109): a yes shows here with Approve / Decline, and that
// code is left out of Use all.
export default function RepInitialsPanel({ summary, reps, suggestions = {}, qbNames = {}, qbNamesPulledAt = null, answers = {} }: { summary: InitialsRow[]; reps: string[]; suggestions?: Record<string, RepSuggestion>; qbNames?: Record<string, { name: string | null; isActive: boolean | null }>; qbNamesPulledAt?: string | null; answers?: Record<string, RepCodeAnswer[]> }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [namesMsg, setNamesMsg] = useState<string | null>(null)

  // QuickBooks' sales rep list (migration 0108): asks Web Connector to pull it now.
  async function refreshNames() {
    setNamesMsg(null)
    const res = await fetch('/admin/api/qbwc/sales-rep-pull', { method: 'POST' }).catch(() => null)
    const json = res ? await res.json().catch(() => ({})) : {}
    setNamesMsg(res?.ok ? 'Requested: names update the next time Web Connector runs (up to 15 minutes).' : json.error ?? 'Could not request it.')
  }
  // "Use all" leaves out suggestions with a caution (QuickBooks names a
  // different person for the same login): those need a person to choose.
  const claimed = (code: string) => (answers[code] ?? []).some((a) => a.answer === 'yes')
  const pending = summary.filter((s) => !s.repEmail && suggestions[s.initials] && !suggestions[s.initials].caution && !claimed(s.initials))
  const claims = summary.filter((s) => !s.repEmail && claimed(s.initials)).length
  const cautioned = summary.filter((s) => !s.repEmail && suggestions[s.initials]?.caution).length
  const pendingCustomers = pending.reduce((n, s) => n + s.customers, 0)

  async function post(initials: string, repEmail: string) {
    const res = await fetch('/admin/api/customer-reps', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'map', initials, repEmail: repEmail || null }),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error || 'Could not save.')
  }

  async function save(initials: string, repEmail: string) {
    setBusy(initials); setError(null); setSaved(null)
    try {
      await post(initials, repEmail)
      setSaved(repEmail ? `QuickBooks rep ${initials} is now ${repEmail}.` : `QuickBooks rep ${initials} is no longer mapped.`)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.')
    } finally {
      setBusy(null)
    }
  }

  async function decide(initials: string, repEmail: string, decision: 'approve' | 'decline') {
    setBusy(initials); setError(null); setSaved(null)
    try {
      const res = await fetch('/admin/api/customer-reps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'answer', initials, repEmail, decision }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not save.')
      setSaved(decision === 'approve' ? `QuickBooks rep ${initials} is now ${repEmail}.` : `Declined ${loginName(repEmail)} for ${initials}.`)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.')
    } finally {
      setBusy(null)
    }
  }

  // One at a time, so a failure names its code and the rest still save.
  async function useAll() {
    setBusy('*'); setError(null); setSaved(null)
    let done = 0
    const failed: string[] = []
    for (const s of pending) {
      try {
        await post(s.initials, suggestions[s.initials].repEmail)
        done++
      } catch {
        failed.push(s.initials)
      }
    }
    setBusy(null)
    if (done) setSaved(`Used ${done} suggestion${done === 1 ? '' : 's'}. Show-account codes (…SHO) may now have suggestions too.`)
    if (failed.length) setError(`Could not save: ${failed.join(', ')}.`)
    router.refresh()
  }

  return (
    <section aria-labelledby="initials-heading" className="mt-6 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <h2 id="initials-heading" className="text-base font-semibold text-gray-900">QuickBooks Rep field → rep account</h2>
      <p className="mt-1 text-sm text-gray-600">
        QuickBooks stores each customer&apos;s rep as initials. Pick the rep account for each; their customers follow
        automatically (unless a rep is set for a customer below).
      </p>
      <p className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-gray-600">
        <span>
          {qbNamesPulledAt
            ? `Names come from QuickBooks' sales rep list (updated ${new Date(qbNamesPulledAt).toLocaleDateString('en-US')}, refreshed weekly).`
            : "Names from QuickBooks' sales rep list appear after the next Web Connector run."}
        </span>
        <button type="button" onClick={refreshNames} className="font-medium text-red-700 underline hover:text-red-800">Refresh names from QuickBooks</button>
        {namesMsg && <span role="status">{namesMsg}</span>}
      </p>
      {claims > 0 && (
        <p className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-900">
          Reps say {claims} code{claims === 1 ? ' is' : 's are'} theirs. Approve or decline each below (marked in green).
        </p>
      )}
      {pending.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-900">
          <span>
            {pending.length} suggestion{pending.length === 1 ? '' : 's'} below, covering {pendingCustomers.toLocaleString()} customer{pendingCustomers === 1 ? '' : 's'}. Check each one, then use them one by one or all at once.
            {cautioned > 0 && ` ${cautioned} more need a look first (marked in amber) and aren't included.`}
          </span>
          <button
            type="button"
            onClick={useAll}
            disabled={busy !== null}
            className="rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
          >
            {busy === '*' ? 'Saving…' : `Use all ${pending.length} suggestions`}
          </button>
        </div>
      )}
      {summary.length === 0 ? (
        <p className="mt-3 text-sm text-gray-600">
          No QuickBooks Rep values yet. Run a customer pull on{' '}
          <a href="/admin/quickbooks/customers" className="font-medium text-red-700 underline">QuickBooks → Customers</a> to read them in.
        </p>
      ) : (
        <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {summary.map((s) => {
            const sug = !s.repEmail ? suggestions[s.initials] : undefined
            return (
              <li key={s.initials} className="text-sm">
                <div className="flex items-center gap-2">
                  <label htmlFor={`map-${s.initials}`} className="w-28 shrink-0">
                    <span className="font-mono font-semibold text-gray-900">{s.initials}</span>
                    {qbNames[s.initials]?.name && (
                      <span className="block truncate text-xs text-gray-900" title={qbNames[s.initials]!.name!}>
                        {qbNames[s.initials]!.name}
                        {qbNames[s.initials]!.isActive === false && <span className="text-amber-800"> (inactive)</span>}
                      </span>
                    )}
                    <span className="block text-xs text-gray-600">{s.customers.toLocaleString()} customer{s.customers === 1 ? '' : 's'}</span>
                  </label>
                  <select
                    key={`${s.initials}-${s.repEmail ?? ''}`}
                    id={`map-${s.initials}`}
                    defaultValue={s.repEmail ?? ''}
                    disabled={busy !== null}
                    onChange={(e) => save(s.initials, e.target.value)}
                    aria-describedby={sug ? `sug-${s.initials}` : undefined}
                    className="min-w-0 flex-1 rounded-md border border-gray-300 bg-white px-2 py-1.5 disabled:opacity-50"
                  >
                    <option value="">Not mapped</option>
                    {s.repEmail && !reps.includes(s.repEmail) && <option value={s.repEmail}>{s.repEmail} (not an active rep)</option>}
                    {reps.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
                {!s.repEmail && (answers[s.initials] ?? []).map((a) => (
                  <p key={a.repEmail} className={`mt-1 flex flex-wrap items-center gap-x-2 pl-[7.5rem] text-xs ${a.answer === 'yes' ? 'text-green-900' : 'text-gray-600'}`}>
                    {a.answer === 'yes' ? (
                      <>
                        <span><span className="font-semibold">{loginName(a.repEmail)}</span> says this is them</span>
                        <button type="button" onClick={() => decide(s.initials, a.repEmail, 'approve')} disabled={busy !== null} aria-label={`Approve ${loginName(a.repEmail)} for ${s.initials}`} className="font-semibold text-green-800 underline hover:text-green-900 disabled:opacity-50">Approve</button>
                        <button type="button" onClick={() => decide(s.initials, a.repEmail, 'decline')} disabled={busy !== null} aria-label={`Decline ${loginName(a.repEmail)} for ${s.initials}`} className="font-medium text-gray-700 underline hover:text-gray-900 disabled:opacity-50">Decline</button>
                      </>
                    ) : (
                      <span>{loginName(a.repEmail)} says this isn&apos;t them</span>
                    )}
                  </p>
                ))}
                {sug && (
                  <p id={`sug-${s.initials}`} className="mt-1 flex flex-wrap items-center gap-x-2 pl-[7.5rem] text-xs text-blue-900">
                    <span>
                      Suggested: <span className="font-semibold">{loginName(sug.repEmail)}</span> ({sug.why})
                    </span>
                    {sug.caution && <span className="basis-full font-medium text-amber-800">{sug.caution}</span>}
                    <button
                      type="button"
                      onClick={() => save(s.initials, sug.repEmail)}
                      disabled={busy !== null}
                      aria-label={`Use ${loginName(sug.repEmail)} for ${s.initials}`}
                      className="font-semibold text-blue-800 underline hover:text-blue-900 disabled:opacity-50"
                    >
                      Use
                    </button>
                  </p>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {saved && <p className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800" role="status">{saved}</p>}
      {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>}
    </section>
  )
}
