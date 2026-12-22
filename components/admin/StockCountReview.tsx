'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'
import type { CountReview } from '@/lib/stock-count-apply'

// Review a submitted count and apply it to Erply (docs/STOCK-COUNT-PLAN.md
// phase 3). Erply's number (when each line was opened) appears here, next to
// the count. Big swings are flagged and applied with a warning (owner,
// 2026-12-17). After Apply, each line shows its result.

const FLAG_TEXT = { fake_stock: 'was placeholder stock', big_swing: 'big swing' } as const

export default function StockCountReview({ review }: { review: CountReview }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null)
  const submitted = review.status === 'submitted'
  const counted = review.lines.filter((l) => l.counted_qty != null)
  const changes = counted.filter((l) => (l.change ?? 0) !== 0)
  const up = changes.filter((l) => (l.change ?? 0) > 0).reduce((n, l) => n + (l.change ?? 0), 0)
  const down = changes.filter((l) => (l.change ?? 0) < 0).reduce((n, l) => n - (l.change ?? 0), 0)
  const flagged = counted.filter((l) => l.flag).length
  const leftOut = review.lines.length - counted.length

  async function act(action: 'apply' | 'reopen' | 'cancel') {
    const ask = action === 'apply'
      ? `Apply to Erply?\n\n${changes.length} product${changes.length === 1 ? '' : 's'} change: +${up} / -${down} units.${flagged ? `\n${flagged} flagged (big swings).` : ''}${leftOut ? `\n${leftOut} not counted: left unchanged.` : ''}`
      : action === 'reopen' ? 'Reopen this count to fix it? Nothing is sent to Erply.' : 'Cancel this count? Nothing is sent to Erply.'
    if (!window.confirm(ask)) return
    setBusy(action)
    setMessage(null)
    try {
      const res = await fetch(`/admin/api/stock-count/${review.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) })
      const err = await readApiError(res, 'Could not save.')
      if (err) return setMessage({ text: err, ok: false })
      if (action === 'apply') {
        const r = (await res.json()) as { ok: boolean; applied: number; unchanged: number; problems: { sku: string; reason: string }[] }
        setMessage({ text: r.ok ? `Applied: ${r.applied} changed in Erply, ${r.unchanged} unchanged.` : `Applied with ${r.problems.length} problem${r.problems.length === 1 ? '' : 's'}: see the lines below.`, ok: r.ok })
      }
      router.refresh()
    } catch {
      setMessage({ text: 'Network error. Check the count before trying again.', ok: false })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div>
      <div className="mt-2 flex items-baseline justify-between gap-3">
        <h1 className="font-mono text-xl font-bold text-gray-900">{review.label}</h1>
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${review.status === 'applied' ? 'bg-green-100 text-green-800' : review.status === 'cancelled' ? 'bg-gray-100 text-gray-600' : 'bg-amber-100 text-amber-800'}`}>
          {review.status === 'applied' ? 'Applied' : review.status === 'cancelled' ? 'Cancelled' : 'Ready to review'}
        </span>
      </div>
      <p className="mt-1 text-xs text-gray-500">
        Counted by {review.started_by} · {new Date(review.started_at).toLocaleString()}
        {review.applied_at && <> · applied by {review.applied_by} · {new Date(review.applied_at).toLocaleString()}</>}
      </p>

      <div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        <div className="rounded-lg border border-gray-200 bg-white p-2"><div className="text-lg font-bold text-gray-900">{counted.length}</div><div className="text-xs text-gray-500">counted</div></div>
        <div className="rounded-lg border border-gray-200 bg-white p-2"><div className="text-lg font-bold text-gray-900">{changes.length}</div><div className="text-xs text-gray-500">changes (+{up} / -{down})</div></div>
        <div className="rounded-lg border border-gray-200 bg-white p-2"><div className="text-lg font-bold text-amber-700">{flagged}</div><div className="text-xs text-gray-500">flagged</div></div>
        <div className="rounded-lg border border-gray-200 bg-white p-2"><div className="text-lg font-bold text-gray-500">{leftOut}</div><div className="text-xs text-gray-500">not counted (unchanged)</div></div>
      </div>

      {message && <p role="status" className={`mt-3 rounded-md px-3 py-2 text-sm ${message.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`}>{message.text}</p>}

      <ul className="mt-3 space-y-2">
        {review.lines.map((l) => (
          <li key={l.id} className={`rounded-xl border bg-white p-3 ${l.flag ? 'border-amber-300' : 'border-gray-200'}`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-mono text-sm font-semibold text-gray-900">
                  {l.sku}
                  {l.added_in_count && <span className="ml-2 rounded bg-blue-100 px-1.5 py-0.5 font-sans text-[11px] font-semibold text-blue-800">added here</span>}
                  {l.flag && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 font-sans text-[11px] font-semibold text-amber-800">{FLAG_TEXT[l.flag]}</span>}
                </div>
                <div className="truncate text-sm text-gray-700">{l.name}</div>
              </div>
              <div className="shrink-0 text-right text-sm tabular-nums">
                {l.counted_qty == null ? (
                  <span className="text-gray-500">not counted</span>
                ) : (
                  <>
                    <div className="text-gray-500">Erply {l.snapshot_qty ?? '?'} → <span className="font-bold text-gray-900">{l.counted_qty}</span></div>
                    {l.change != null && l.change !== 0 && <div className={`font-semibold ${l.change > 0 ? 'text-green-700' : 'text-red-700'}`}>{l.change > 0 ? '+' : ''}{l.change}</div>}
                    {l.change === 0 && <div className="text-xs text-gray-500">no change</div>}
                  </>
                )}
              </div>
            </div>
            {l.result && (
              <div className={`mt-1 text-xs ${l.result.startsWith('ok') ? 'text-green-700' : 'text-red-700'}`}>{l.result}</div>
            )}
          </li>
        ))}
      </ul>

      {submitted && (
        <div className="mt-6 flex flex-wrap gap-3 pb-10">
          <button type="button" onClick={() => void act('apply')} disabled={!!busy || counted.length === 0} className="flex-1 rounded-lg bg-green-700 px-4 py-3 text-base font-semibold text-white hover:bg-green-800 disabled:opacity-50">
            {busy === 'apply' ? 'Applying to Erply…' : `Apply to Erply (${changes.length} change${changes.length === 1 ? '' : 's'})`}
          </button>
          <button type="button" onClick={() => void act('reopen')} disabled={!!busy} className="rounded-lg border border-gray-300 bg-white px-4 py-3 text-sm font-semibold text-gray-700">Reopen to fix</button>
          <button type="button" onClick={() => void act('cancel')} disabled={!!busy} className="rounded-lg border border-gray-300 bg-white px-4 py-3 text-sm font-semibold text-gray-700">Cancel</button>
        </div>
      )}
    </div>
  )
}
