'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'
import { MAX_SET, TIER_CHOICES } from '@/lib/customer-tier-choices'
import type { CustomerEvidence, ErplyCustomerRow } from '@/lib/customer-tiers'

// /admin/customer-tiers table. Select customers (this page, or every customer
// matching the filters), pick a tier, Set tier. Selections bigger than MAX_SET
// go in chunks; each chunk is written to Erply and read back before the next.

export type TierRow = ErplyCustomerRow & { evidence: CustomerEvidence }

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short' }) : 'never')
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', year: 'numeric' }) : '')
const TIER_BADGE: Record<string, string> = {
  Retail: 'bg-gray-100 text-gray-700',
  Wholesale: 'bg-blue-100 text-blue-800',
  'Distribution-Chain': 'bg-purple-100 text-purple-800',
  Exclusive: 'bg-amber-100 text-amber-800',
}
const SITE_TIER_LABEL: Record<string, string> = Object.fromEntries(TIER_CHOICES.map((t) => [t.code, t.label]))

async function post(body: Record<string, unknown>): Promise<{ error: string | null; json: Record<string, unknown> }> {
  const res = await fetch('/admin/api/customer-tiers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const error = await readApiError(res.clone(), 'Could not save.')
  return { error, json: error ? {} : await res.json().catch(() => ({})) }
}

export default function CustomerTiersTable({ rows, matchingIds, pulledAt, empty }: { rows: TierRow[]; matchingIds: number[]; pulledAt: string | null; empty: boolean }) {
  const router = useRouter()
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [tier, setTier] = useState<string>('')
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  const toggle = (id: number) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const pageIds = rows.map((r) => r.customer_id)
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id))

  async function refresh() {
    setBusy('Reading every customer from Erply (about a minute)…')
    setMsg(null)
    try {
      const { error, json } = await post({ action: 'refresh' })
      setMsg(error ?? `Read ${json.pulled} customers from Erply${Number(json.removed) ? `, removed ${json.removed} Erply no longer has` : ''}.`)
      router.refresh()
    } catch {
      setMsg('Network error. Please try again.')
    } finally {
      setBusy(null)
    }
  }

  async function apply() {
    const ids = [...selected]
    const label = TIER_CHOICES.find((t) => t.group === tier)?.label
    if (!label || ids.length === 0) return
    if (!confirm(`Set ${ids.length} customer${ids.length === 1 ? '' : 's'} to ${label}? This changes their prices in Erply and on lyusa.app.`)) return
    setMsg(null)
    let changed = 0, unchanged = 0
    const failed: string[] = []
    try {
      for (let i = 0; i < ids.length; i += MAX_SET) {
        setBusy(`Setting ${Math.min(i + MAX_SET, ids.length)} of ${ids.length}…`)
        const { error, json } = await post({ action: 'set', customerIds: ids.slice(i, i + MAX_SET), tier })
        if (error) { failed.push(error); break }
        changed += Number(json.changed ?? 0)
        unchanged += Number(json.unchanged ?? 0)
        for (const f of (json.failed as { customerId: number; error: string }[] | undefined) ?? []) failed.push(`#${f.customerId}: ${f.error}`)
      }
      setMsg(`Changed ${changed}${unchanged ? `, ${unchanged} already ${label}` : ''}.${failed.length ? ` ${failed.length} failed: ${failed.slice(0, 5).join('; ')}${failed.length > 5 ? '…' : ''}` : ''}`)
      if (!failed.length) setSelected(new Set())
      router.refresh()
    } catch {
      setMsg('Network error. Some customers may have changed; refresh from Erply to see where things stand.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white px-4 py-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold text-gray-900">{selected.size} selected</span>
          {matchingIds.length > 0 && selected.size < matchingIds.length && (
            <button type="button" onClick={() => setSelected(new Set(matchingIds))} className="text-red-600 hover:underline">
              Select all {matchingIds.length} matching
            </button>
          )}
          {selected.size > 0 && <button type="button" onClick={() => setSelected(new Set())} className="text-gray-500 hover:underline">Clear</button>}
          <select aria-label="Tier to set" value={tier} onChange={(e) => setTier(e.target.value)} className="ml-2 rounded-lg border border-gray-300 px-2 py-1 text-sm text-gray-900">
            <option value="">Tier…</option>
            {TIER_CHOICES.map((t) => <option key={t.group} value={t.group}>{t.label}</option>)}
          </select>
          <button
            type="button"
            onClick={apply}
            disabled={!!busy || !tier || selected.size === 0}
            className="rounded-lg bg-gray-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-gray-700 disabled:opacity-50"
          >
            Set tier
          </button>
        </div>
        <div className="text-right text-xs text-gray-500">
          <div>From Erply: {when(pulledAt)}</div>
          <button type="button" onClick={refresh} disabled={!!busy} className="text-red-600 hover:underline disabled:opacity-50">Refresh from Erply</button>
        </div>
      </div>
      {(busy || msg) && <p className="mt-2 text-sm text-gray-700">{busy ?? msg}</p>}

      {empty ? (
        <p className="mt-4 text-sm text-gray-500">No customers here yet. Press Refresh from Erply to read them.</p>
      ) : rows.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500">No customers match.</p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-xl border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs font-semibold uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-3 py-2">
                  <input
                    type="checkbox"
                    aria-label="Select this page"
                    checked={allOnPage}
                    onChange={() => setSelected((s) => { const n = new Set(s); for (const id of pageIds) { if (allOnPage) n.delete(id); else n.add(id) } return n })}
                  />
                </th>
                <th className="px-3 py-2">Customer</th>
                <th className="px-3 py-2">Erply tier</th>
                <th className="px-3 py-2">What we know</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((r) => {
                const e = r.evidence
                return (
                  <tr key={r.customer_id} className="align-top">
                    <td className="px-3 py-2"><input type="checkbox" aria-label={`Select ${r.company || r.name || r.customer_id}`} checked={selected.has(r.customer_id)} onChange={() => toggle(r.customer_id)} /></td>
                    <td className="px-3 py-2">
                      <div className="font-medium text-gray-900">{r.company || r.name || '(no name)'}</div>
                      {r.company && r.name && <div className="text-xs text-gray-500">{r.name}</div>}
                      <div className="break-all text-xs text-gray-500">{r.email || 'no email'} · Erply #{r.customer_id}</div>
                    </td>
                    <td className="px-3 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${TIER_BADGE[r.group_name ?? ''] ?? 'bg-red-50 text-red-700'}`}>
                        {r.group_name ?? `group ${r.group_id}`}
                      </span>
                      {e.siteTier && <div className="mt-1 text-xs text-gray-500">lyusa.app: {SITE_TIER_LABEL[e.siteTier] ?? e.siteTier}</div>}
                    </td>
                    <td className="px-3 py-2 text-xs text-gray-700">
                      <ul className="space-y-0.5">
                        {e.inQuickBooks && <li>In QuickBooks</li>}
                        {e.orders > 0 && <li>{e.orders} lyusa.app order{e.orders === 1 ? '' : 's'}, last {day(e.lastOrderAt)}</li>}
                        {e.cert && <li>Resale certificate: {e.cert}</li>}
                        {e.onLyUsa && <li>ly-usa.com account</li>}
                        {!e.inQuickBooks && !e.orders && !e.cert && !e.onLyUsa && <li className="text-gray-500">Nothing else on file</li>}
                      </ul>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
