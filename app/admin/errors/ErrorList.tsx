'use client'

import { useState } from 'react'
import type { ErrorGroup } from '@/lib/error-log-db'

const SOURCE_LABEL: Record<ErrorGroup['source'], string> = {
  request: 'Page / API crash',
  console: 'Logged by the app',
  job: 'Background job',
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export default function ErrorList({ initialGroups }: { initialGroups: ErrorGroup[] }) {
  const [groups, setGroups] = useState(initialGroups)
  const [busy, setBusy] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})

  async function act(g: ErrorGroup, action: 'resolve' | 'reopen') {
    setBusy(g.fingerprint)
    setErrors((e) => ({ ...e, [g.fingerprint]: '' }))
    try {
      const res = await fetch('/admin/api/errors', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fingerprint: g.fingerprint, action }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not update.')
      setGroups((gs) => gs.map((x) => (x.fingerprint === g.fingerprint ? { ...x, resolved: action === 'resolve', resolved_at: json.resolved_at, resolved_by: json.resolved_by } : x)))
    } catch (err) {
      setErrors((e) => ({ ...e, [g.fingerprint]: err instanceof Error ? err.message : 'Could not update.' }))
    } finally {
      setBusy(null)
    }
  }

  return (
    <ul className="space-y-3">
      {groups.map((g) => (
        <li key={g.fingerprint} className={`rounded-xl border bg-white p-4 shadow-sm ${g.resolved ? 'border-gray-200 opacity-75' : 'border-amber-200'}`}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="break-words font-mono text-sm text-gray-900">{g.message}</p>
              <p className="mt-1 text-xs text-gray-600">
                {SOURCE_LABEL[g.source]}
                {g.route && <> · <span className="font-mono">{g.method ? `${g.method} ` : ''}{g.route}</span></>}
                {' · '}
                <span className="font-medium">{g.total}×</span> · last {when(g.last_seen)} · first {when(g.first_seen)}
              </p>
              {g.resolved && g.resolved_at && (
                <p className="mt-0.5 text-xs text-green-800">Resolved {when(g.resolved_at)}{g.resolved_by ? ` by ${g.resolved_by}` : ''}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => act(g, g.resolved ? 'reopen' : 'resolve')}
              disabled={busy === g.fingerprint}
              className="shrink-0 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              {g.resolved ? 'Reopen' : 'Mark resolved'}
            </button>
          </div>
          {g.detail && (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-gray-600">Details</summary>
              <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-gray-50 p-2 text-xs text-gray-800">{g.detail}</pre>
            </details>
          )}
          {errors[g.fingerprint] && <p className="mt-2 text-sm text-red-700" role="alert">{errors[g.fingerprint]}</p>}
        </li>
      ))}
    </ul>
  )
}
