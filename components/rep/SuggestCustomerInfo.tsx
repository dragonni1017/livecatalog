'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

// "Suggest missing info" on /rep/customers/[listId] (migration 0103): the rep
// fills in what QuickBooks is missing (or has wrong); the office keys it into
// QuickBooks from /admin/customer-info. Fields QuickBooks lacks come first.
type Field = 'email' | 'phone' | 'company'
const LABEL: Record<Field, string> = { email: 'Email', phone: 'Phone', company: 'Company name' }
const TYPE: Record<Field, string> = { email: 'email', phone: 'tel', company: 'text' }

export default function SuggestCustomerInfo({ listId, current }: { listId: string; current: Record<Field, string | null> }) {
  const router = useRouter()
  const [values, setValues] = useState<Record<Field | 'note', string>>({ email: '', phone: '', company: '', note: '' })
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const fields = (['email', 'phone', 'company'] as Field[]).sort((a, b) => Number(!!current[a]) - Number(!!current[b]))
  const missingCount = fields.filter((f) => !current[f]).length

  async function send(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setStatus(null)
    const res = await fetch('/rep/api/customer-info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ listId, ...values }),
    }).catch(() => null)
    const data = res ? await res.json().catch(() => ({})) : {}
    setBusy(false)
    if (!res?.ok) {
      setStatus({ ok: false, text: data.error ?? 'Could not send. Please try again.' })
      return
    }
    setValues({ email: '', phone: '', company: '', note: '' })
    setStatus({
      ok: true,
      text: data.added
        ? 'Sent to the office. It shows here once it’s in QuickBooks.'
        : 'Already sent: the office has that one waiting.',
    })
    router.refresh()
  }

  return (
    <section aria-labelledby="suggest-h" className="mt-8 rounded-xl border border-gray-200 bg-white p-5">
      <h2 id="suggest-h" className="text-lg font-semibold text-gray-900">Suggest missing info</h2>
      <p className="mt-1 text-sm text-gray-600">
        {missingCount
          ? `QuickBooks is missing ${missingCount === 1 ? 'one detail' : `${missingCount} details`} for this customer. `
          : 'Something wrong or out of date? '}
        Fill in what you know; the office adds it to QuickBooks.
      </p>
      <form onSubmit={send} className="mt-4 grid gap-4 sm:grid-cols-2">
        {fields.map((f) => (
          <div key={f}>
            <label htmlFor={`suggest-${f}`} className="block text-xs font-medium text-gray-700">{LABEL[f]}</label>
            <input
              id={`suggest-${f}`}
              type={TYPE[f]}
              value={values[f]}
              onChange={(e) => setValues((v) => ({ ...v, [f]: e.target.value }))}
              aria-describedby={`suggest-${f}-qb`}
              className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
            <p id={`suggest-${f}-qb`} className={`mt-1 text-xs ${current[f] ? 'text-gray-600' : 'font-medium text-amber-800'}`}>
              {current[f] ? `QuickBooks has: ${current[f]}` : 'Missing in QuickBooks'}
            </p>
          </div>
        ))}
        <div className="sm:col-span-2">
          <label htmlFor="suggest-note" className="block text-xs font-medium text-gray-700">Note for the office (optional)</label>
          <textarea
            id="suggest-note"
            rows={2}
            maxLength={500}
            value={values.note}
            onChange={(e) => setValues((v) => ({ ...v, note: e.target.value }))}
            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
          <button type="submit" disabled={busy} className="rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50">
            {busy ? 'Sending…' : 'Send to the office'}
          </button>
          <p role="status" aria-live="polite" className={`text-sm ${status?.ok ? 'text-green-700' : 'text-red-700'}`}>{status?.text ?? ''}</p>
        </div>
      </form>
    </section>
  )
}
