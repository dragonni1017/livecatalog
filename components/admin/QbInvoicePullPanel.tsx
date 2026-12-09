'use client'

import { useEffect, useState } from 'react'
import { readApiError, TRANSPORT_ERROR } from '@/lib/admin-fetch'

// "Invoice history" on /admin/quickbooks/customers (migration 0105): the last
// 12 months of QuickBooks invoice headers, which give reps "last invoice" and
// "gone quiet" on My customers. Requests a pull and polls its progress; the
// pull itself runs when Web Connector next polls. It also re-runs weekly.

export interface InvoicePull {
  status: 'idle' | 'requested' | 'in_progress' | 'done' | 'error'
  pulled_count: number
  error_message: string | null
  requested_at: string | null
  completed_at: string | null
}

const LABEL: Record<InvoicePull['status'], string> = {
  idle: 'Not pulled yet.',
  requested: 'Requested: waiting for Web Connector to poll.',
  in_progress: 'Pulling…',
  done: 'Up to date.',
  error: 'The last pull failed',
}

const fmt = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** Invoice line items for reps' "Usually buys" (migration 0111). lineCount null = not set up. */
export interface InvoiceLinesStatus {
  lineCount: number | null
  withLines: boolean
  linesError: string | null
}

export default function QbInvoicePullPanel({
  initialPull,
  initialCount,
  initialLines,
  unavailable,
}: {
  initialPull: InvoicePull | null
  initialCount: number
  initialLines?: InvoiceLinesStatus
  unavailable?: boolean
}) {
  const [pull, setPull] = useState<InvoicePull | null>(initialPull)
  const [count, setCount] = useState(initialCount)
  const [lines, setLines] = useState<InvoiceLinesStatus | undefined>(initialLines)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const polling = pull?.status === 'requested' || pull?.status === 'in_progress'

  useEffect(() => {
    if (!polling) return
    const id = setInterval(async () => {
      try {
        const res = await fetch('/admin/api/qbwc/invoice-pull')
        if (!(await readApiError(res, ''))) {
          const json = await res.json()
          setPull(json.pull)
          setCount(json.invoiceCount)
          if (json.lines) setLines(json.lines)
        }
      } catch {
        /* transient: next tick retries */
      }
    }, 5000)
    return () => clearInterval(id)
  }, [polling])

  // Sales summaries (lib/sales-stats.ts, migration 0115): normally nightly.
  const [rebuilding, setRebuilding] = useState(false)
  const [rebuildMsg, setRebuildMsg] = useState<string | null>(null)
  async function rebuild() {
    setRebuilding(true)
    setRebuildMsg(null)
    try {
      const res = await fetch('/admin/api/sales-stats', { method: 'POST' })
      const json = (await res.json().catch(() => ({}))) as { message?: string }
      setRebuildMsg(json.message ?? (res.ok ? 'Rebuilt.' : 'Could not rebuild.'))
    } catch {
      setRebuildMsg(TRANSPORT_ERROR)
    } finally {
      setRebuilding(false)
    }
  }

  async function request() {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/admin/api/qbwc/invoice-pull', { method: 'POST' })
      const err = await readApiError(res, 'Could not request the pull.')
      if (err) setMsg(err)
      else setPull((p) => ({ ...(p ?? { pulled_count: 0, requested_at: null, completed_at: null }), status: 'requested', error_message: null }))
    } catch {
      setMsg(TRANSPORT_ERROR)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="inv-pull-h" className="mt-6 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="inv-pull-h" className="text-sm font-semibold uppercase tracking-wide text-gray-500">Invoice history (last 12 months)</h2>
          {unavailable ? (
            <p className="mt-1 text-sm text-amber-800">Run migration 0105_qb_invoices.sql in the Supabase SQL editor first.</p>
          ) : (
            <>
              <p className="mt-1 text-sm text-gray-700" role="status" aria-live="polite">
                {pull ? LABEL[pull.status] : LABEL.idle}
                {pull?.status === 'error' && pull.error_message ? `: ${pull.error_message}` : ''}
                {pull?.status === 'in_progress' ? ` ${pull.pulled_count.toLocaleString()} invoices so far.` : ''}
              </p>
              <p className="mt-0.5 text-xs text-gray-600">
                {count.toLocaleString()} invoice{count === 1 ? '' : 's'} stored
                {pull?.completed_at ? ` · last completed ${fmt(pull.completed_at)}` : ''} · re-pulls itself weekly
              </p>
              {lines && lines.lineCount !== null && (
                <p className="mt-0.5 text-xs text-gray-600">
                  {lines.lineCount.toLocaleString()} invoice line{lines.lineCount === 1 ? '' : 's'} stored for reps&apos; &ldquo;Usually buys&rdquo;
                  {lines.linesError && !lines.withLines && (
                    <span className="text-amber-800"> · this pull skipped lines after QuickBooks refused them ({lines.linesError}); the next pull tries again</span>
                  )}
                </p>
              )}
            </>
          )}
        </div>
        {!unavailable && (
          <button
            type="button"
            onClick={request}
            disabled={busy || polling}
            className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            {polling ? 'Pulling…' : busy ? 'Requesting…' : 'Pull invoice history'}
          </button>
        )}
      </div>
      <p className="mt-3 text-xs text-gray-600">
        Each invoice&apos;s date, customer, subtotal and item lines are read (no addresses or memos). Reps see each customer&apos;s
        last invoice, who has gone quiet and what they usually buy; the storefront&apos;s Best Sellers and &ldquo;Customers also
        ordered&rdquo; come from the sales summaries, rebuilt nightly after a pull.
      </p>
      {!unavailable && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={rebuild}
            disabled={rebuilding}
            className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50"
          >
            {rebuilding ? 'Rebuilding…' : 'Rebuild sales summaries now'}
          </button>
          <p role="status" aria-live="polite" className="text-xs text-gray-700">{rebuildMsg ?? ''}</p>
        </div>
      )}
      {msg && <p className="mt-2 text-sm text-red-700" role="alert">{msg}</p>}
    </section>
  )
}
