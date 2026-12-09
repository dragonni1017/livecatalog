'use client'

import { useState } from 'react'
import type { SignupRow } from '@/lib/newsletter'

export default function NewsletterTable({ initial, total, shown }: { initial: SignupRow[]; total: number; shown: number }) {
  const [rows, setRows] = useState(initial)
  const [removed, setRemoved] = useState(0)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  async function remove(email: string) {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/admin/api/newsletter', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok && res.status !== 404) {
        setMessage(data.error || 'Could not remove it. Please try again.')
        return
      }
      setRows((r) => r.filter((x) => x.email !== email))
      setRemoved((n) => n + 1)
      setMessage(`Removed ${email}.`)
    } catch {
      setMessage('Could not remove it. Please try again.')
    } finally {
      setBusy(false)
      setConfirming(null)
    }
  }

  const count = total - removed
  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-gray-700">
          {count.toLocaleString()} signup{count === 1 ? '' : 's'}
          {count > shown ? ` (newest ${shown.toLocaleString()} shown; the export has all)` : ''}
        </p>
        {count > 0 && (
          <a href="/admin/api/newsletter" className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50">
            Download CSV
          </a>
        )}
      </div>
      <p role="status" aria-live="polite" className="mt-2 text-sm text-gray-700">{message ?? ''}</p>
      {rows.length === 0 ? (
        <p className="mt-4 rounded-lg border border-gray-200 bg-white px-4 py-6 text-center text-sm text-gray-600">No signups yet.</p>
      ) : (
        <div className="mt-2 overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-600">
              <tr>
                <th scope="col" className="px-4 py-2">Email</th>
                <th scope="col" className="px-4 py-2">Signed up</th>
                <th scope="col" className="px-4 py-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((r) => (
                <tr key={r.email}>
                  <td className="break-all px-4 py-2 text-gray-900">{r.email}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-gray-600">{new Date(r.created_at).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles' })}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-right">
                    {confirming === r.email ? (
                      <span className="inline-flex gap-2">
                        <button type="button" disabled={busy} onClick={() => remove(r.email)} className="rounded-md bg-red-700 px-2 py-1 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50">
                          Remove {r.email}
                        </button>
                        <button type="button" disabled={busy} onClick={() => setConfirming(null)} className="rounded-md border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50">
                          Keep
                        </button>
                      </span>
                    ) : (
                      <button type="button" onClick={() => setConfirming(r.email)} className="text-xs text-red-700 underline hover:text-red-800" aria-label={`Remove ${r.email}`}>
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
