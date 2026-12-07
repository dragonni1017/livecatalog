'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

export default function RunBackupButton() {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  async function run() {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/admin/api/backups', { method: 'POST' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'The backup failed.')
      setMessage({ ok: true, text: `Backed up ${json.tables} tables, ${Number(json.rows).toLocaleString('en-US')} rows (${(json.bytes / 1_048_576).toFixed(1)} MB).` })
      router.refresh()
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'The backup failed.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="button"
        onClick={run}
        disabled={busy}
        className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-700 disabled:opacity-50"
      >
        {busy ? 'Backing up… (about a minute)' : 'Run backup now'}
      </button>
      {message && (
        <p className={`text-sm ${message.ok ? 'text-green-800' : 'text-red-700'}`} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
    </div>
  )
}
