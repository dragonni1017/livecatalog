'use client'

import { useId, useState } from 'react'
import { useRouter } from 'next/navigation'
import { NOTE_MAX, OUTCOME_LABEL, OUTCOMES, type Outcome } from '@/lib/followups'

// "Log a call" (migration 0107, lib/followups.ts), on /admin/gone-quiet rows
// and a rep's customer page. Posts to the admin or rep route (`endpoint`),
// which checks who may log for whom; then refreshes so "last contact" updates.
export default function LogCall({ endpoint, listId, customerLabel, startOpen = false }: { endpoint: '/admin/api/followups' | '/rep/api/followups'; listId: string; customerLabel: string; startOpen?: boolean }) {
  const router = useRouter()
  const ids = useId()
  const [open, setOpen] = useState(startOpen)
  const [outcome, setOutcome] = useState<Outcome | ''>('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setMsg(null)
    const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ listId, outcome, note }) }).catch(() => null)
    const data = res ? await res.json().catch(() => ({})) : {}
    setBusy(false)
    if (!res?.ok) return setMsg({ ok: false, text: data.error ?? 'Could not save. Please try again.' })
    setOutcome('')
    setNote('')
    setOpen(startOpen)
    setMsg({ ok: true, text: 'Call logged.' })
    router.refresh()
  }

  return (
    <div>
      {!open ? (
        <button type="button" onClick={() => { setOpen(true); setMsg(null) }} className="whitespace-nowrap rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-800 hover:bg-gray-50" aria-label={`Log a call to ${customerLabel}`}>
          Log a call
        </button>
      ) : (
        <form onSubmit={save} className="space-y-2" aria-label={`Log a call to ${customerLabel}`}>
          <div>
            <label htmlFor={`${ids}-o`} className="block text-xs font-medium text-gray-700">How did it go?</label>
            <select id={`${ids}-o`} value={outcome} required onChange={(e) => setOutcome(e.target.value as Outcome)} className="mt-1 w-full rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm">
              <option value="" disabled>Choose…</option>
              {OUTCOMES.map((o) => <option key={o} value={o}>{OUTCOME_LABEL[o]}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor={`${ids}-n`} className="block text-xs font-medium text-gray-700">Note{outcome === 'other' ? '' : ' (optional)'}</label>
            <textarea id={`${ids}-n`} rows={2} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm" />
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={busy || !outcome} className="rounded-md bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
            {!startOpen && <button type="button" onClick={() => setOpen(false)} className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs text-gray-800 hover:bg-gray-50">Cancel</button>}
          </div>
        </form>
      )}
      <p role="status" aria-live="polite" className={`mt-1 text-xs ${msg?.ok ? 'text-green-700' : 'text-red-700'}`}>{msg?.text ?? ''}</p>
    </div>
  )
}
