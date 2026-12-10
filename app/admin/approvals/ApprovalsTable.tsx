'use client'

import { useState } from 'react'
import type { WaitingAccount } from '@/lib/account-approvals'
import type { TierOption } from '@/lib/account-approvals-load'

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—')
const money = (c: number) => `$${(c / 100).toFixed(2)}`

type RowState = { tier: string; rep: string; notify: boolean; busy: boolean; done: string | null; error: string | null }

export default function ApprovalsTable({ initial, tiers, reps }: { initial: WaitingAccount[]; tiers: TierOption[]; reps: string[] }) {
  const [rows] = useState(initial)
  const [state, setState] = useState<Record<string, RowState>>(() =>
    Object.fromEntries(initial.map((r) => [r.email, { tier: r.suggestedTier ?? '', rep: r.suggestedRep ?? '', notify: true, busy: false, done: null, error: null }])),
  )
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [bulkTier, setBulkTier] = useState('')
  const [bulkNotify, setBulkNotify] = useState(true)
  const [bulkMsg, setBulkMsg] = useState<string | null>(null)
  // Search (2026-12-10): filters by name, company, email or phone as you type.
  const [query, setQuery] = useState('')

  const set = (email: string, patch: Partial<RowState>) => setState((s) => ({ ...s, [email]: { ...s[email], ...patch } }))
  const open = rows.filter((r) => !state[r.email]?.done)
  const q = query.trim().toLowerCase()
  const shown = q ? rows.filter((r) => [r.name, r.company, r.email, r.phone].some((v) => (v ?? '').toLowerCase().includes(q))) : rows
  const shownEmails = new Set(shown.map((r) => r.email))
  // Only rows you can see are acted on, so a search can't hide a selection.
  const pickedShown = [...picked].filter((e) => shownEmails.has(e))

  async function post(body: unknown) {
    const res = await fetch('/admin/api/approvals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error || 'Could not save.')
    return json.results as { email: string; ok: boolean; message?: string; emailed?: boolean }[]
  }
  function applyResults(results: { email: string; ok: boolean; message?: string; emailed?: boolean }[], doneLabel: string) {
    for (const r of results) set(r.email, r.ok ? { busy: false, done: `${doneLabel}${r.emailed ? ', emailed' : ''}${r.message ? ` (${r.message})` : ''}`, error: null } : { busy: false, error: r.message ?? 'Not saved.' })
  }

  async function approveOne(r: WaitingAccount) {
    const s = state[r.email]
    if (!s.tier) return set(r.email, { error: 'Choose a price tier first.' })
    set(r.email, { busy: true, error: null })
    try {
      applyResults(await post({ action: 'approve', tier: s.tier, notify: s.notify, items: [{ email: r.email, rep: s.rep || null }] }), `Approved: ${tiers.find((t) => t.code === s.tier)?.label ?? s.tier}`)
    } catch (err) { set(r.email, { busy: false, error: err instanceof Error ? err.message : 'Could not save.' }) }
  }
  async function standardOne(r: WaitingAccount) {
    set(r.email, { busy: true, error: null })
    try { applyResults(await post({ action: 'standard', items: [{ email: r.email }] }), 'Kept at standard pricing') }
    catch (err) { set(r.email, { busy: false, error: err instanceof Error ? err.message : 'Could not save.' }) }
  }
  async function approvePicked() {
    setBulkMsg(null)
    if (!bulkTier) return setBulkMsg('Choose a price tier for the selected accounts.')
    const emails = pickedShown.filter((e) => !state[e]?.done)
    if (!emails.length) return setBulkMsg('Select at least one account.')
    for (const e of emails) set(e, { busy: true, error: null })
    try {
      const results = await post({ action: 'approve', tier: bulkTier, notify: bulkNotify, items: emails.map((e) => ({ email: e, rep: state[e]?.rep || null })) })
      applyResults(results, `Approved: ${tiers.find((t) => t.code === bulkTier)?.label ?? bulkTier}`)
      setBulkMsg(`${results.filter((r) => r.ok).length} of ${emails.length} approved.`)
      setPicked(new Set())
    } catch (err) {
      for (const e of emails) set(e, { busy: false })
      setBulkMsg(err instanceof Error ? err.message : 'Could not save.')
    }
  }

  return (
    <div className="mt-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-gray-700">
          {open.length} waiting · {rows.length - open.length} done this visit
          {q && ` · showing ${shown.length} matching “${query.trim()}”`}
        </p>
        <div className="flex items-center gap-2">
          <label htmlFor="approvals-search" className="text-sm text-gray-700">Search</label>
          <input
            id="approvals-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Name, company, email or phone"
            className="w-64 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-900 placeholder-gray-500"
          />
        </div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 bg-white p-3 text-sm">
        <span className="text-gray-700">{pickedShown.length} selected:</span>
        <select aria-label="Price tier for the selected accounts" value={bulkTier} onChange={(e) => setBulkTier(e.target.value)} className="rounded-md border border-gray-300 bg-white px-2 py-1 text-sm">
          <option value="">Choose a tier…</option>
          {tiers.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-gray-700">
          <input type="checkbox" checked={bulkNotify} onChange={(e) => setBulkNotify(e.target.checked)} className="h-4 w-4 rounded border-gray-300" />
          Email them that they&apos;re approved
        </label>
        <button type="button" onClick={approvePicked} className="rounded-md bg-green-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-800">Approve selected</button>
        {bulkMsg && <span className="text-gray-700" role="status">{bulkMsg}</span>}
      </div>

      {/* Four columns that wrap instead of seven side by side, so the table
          fits the page without scrolling sideways (2026-12-10). */}
      <div className="rounded-lg border border-gray-200 bg-white">
        <table className="w-full table-fixed text-sm">
          <caption className="sr-only">New accounts waiting for approval</caption>
          <thead className="bg-gray-50 text-left text-xs text-gray-600">
            <tr>
              <th className="w-10 px-3 py-2"><span className="sr-only">Select</span></th>
              <th className="w-[34%] px-3 py-2">Account</th>
              <th className="px-3 py-2">Likely Erply customer</th>
              <th className="w-[30%] px-3 py-2">Approve as</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 align-top">
            {shown.length === 0 && (
              <tr><td colSpan={4} className="px-3 py-6 text-center text-sm text-gray-600">No account matches “{query.trim()}”.</td></tr>
            )}
            {shown.map((r) => {
              const s = state[r.email]
              return (
                <tr key={r.email} className={s.done ? 'bg-green-50' : ''}>
                  <td className="px-3 py-3">
                    {!s.done && (
                      <input type="checkbox" aria-label={`Select ${r.email}`} checked={picked.has(r.email)} className="h-4 w-4 rounded border-gray-300"
                        onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(r.email)) n.delete(r.email); else n.add(r.email); return n })} />
                    )}
                  </td>
                  <td className="px-3 py-3">
                    <span className="block font-medium text-gray-900">{r.company || r.name || r.email}</span>
                    {(r.company && r.name) && <span className="block text-gray-700">{r.name}</span>}
                    <span className="block break-words text-xs text-gray-600">{r.email}{r.phone ? ` · ${r.phone}` : ''}</span>
                    <span className="mt-1 block text-xs text-gray-600">
                      Signed up {fmtDate(r.signedUpAt)} · {r.lastSignInAt ? `last in ${fmtDate(r.lastSignInAt)}` : 'never signed in'} ·{' '}
                      {r.orderCount ? `${r.orderCount} order${r.orderCount === 1 ? '' : 's'}, ${money(r.orderTotalCents)}` : 'no orders'}
                    </span>
                  </td>
                  <td className="break-words px-3 py-3 text-xs">
                    {r.erply ? (
                      <>
                        <span className="block font-medium text-gray-900">{r.erply.label} <span className="font-normal text-gray-600">#{r.erply.customerId}</span></span>
                        <span className="block text-gray-700">{r.erply.group ?? 'no group'} · <span className={r.erply.confidence === 'POSSIBLE' ? 'text-amber-800' : 'text-green-800'}>{r.erply.confidence}</span></span>
                        <span className="block text-gray-600">{r.erply.why}</span>
                      </>
                    ) : <span className="text-gray-600">no match</span>}
                  </td>
                  <td className="px-3 py-3">
                    {s.done ? (
                      <span className="text-sm font-medium text-green-800" role="status">{s.done}</span>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        <select aria-label={`Price tier for ${r.email}`} value={s.tier} onChange={(e) => set(r.email, { tier: e.target.value })} className="w-full rounded-md border border-gray-300 bg-white px-2 py-1 text-sm">
                          <option value="">Choose a tier…</option>
                          {tiers.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
                        </select>
                        {r.suggestedTierWhy && <span className="text-xs text-gray-600">Suggested: {r.suggestedTierWhy}</span>}
                        <select aria-label={`Sales rep for ${r.email}`} value={s.rep} onChange={(e) => set(r.email, { rep: e.target.value })} className="w-full rounded-md border border-gray-300 bg-white px-2 py-1 text-sm">
                          <option value="">No sales rep</option>
                          {reps.map((e) => <option key={e} value={e}>{e}</option>)}
                        </select>
                        <label className="flex items-center gap-1.5 text-xs text-gray-700">
                          <input type="checkbox" checked={s.notify} onChange={(e) => set(r.email, { notify: e.target.checked })} className="h-4 w-4 rounded border-gray-300" />
                          Email them that they&apos;re approved
                        </label>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          <button type="button" disabled={s.busy} onClick={() => approveOne(r)} className="rounded-md bg-green-700 px-3 py-1 text-xs font-semibold text-white hover:bg-green-800 disabled:opacity-50">Approve</button>
                          <button type="button" disabled={s.busy} onClick={() => standardOne(r)} className="rounded-md border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">Keep at standard pricing</button>
                        </div>
                      </div>
                    )}
                    {s.error && <p className="mt-1 text-xs text-red-700" role="alert">{s.error}</p>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
