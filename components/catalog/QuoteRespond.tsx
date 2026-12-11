'use client'

import { useState } from 'react'
import { QUOTE_MESSAGE_MAX, type QuoteResponse } from '@/lib/quotes-shared'

/** /quote/<token>: Approve or Ask for changes, sent to the rep (POST /api/quotes/[token]/respond). */
export default function QuoteRespond({ token, initial, initialAt }: { token: string; initial: QuoteResponse | null; initialAt: string | null }) {
  const [answer, setAnswer] = useState<{ response: QuoteResponse; at: string } | null>(initial && initialAt ? { response: initial, at: initialAt } : null)
  const [mode, setMode] = useState<QuoteResponse | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function send(response: QuoteResponse) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/quotes/${token}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ response, message }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error ?? 'Couldn’t send. Please try again.')
        return
      }
      setAnswer({ response, at: data.at })
      setMode(null)
      setMessage('')
    } finally {
      setBusy(false)
    }
  }

  const btn = 'rounded-md px-4 py-2 text-sm font-semibold disabled:opacity-50'
  return (
    <section aria-labelledby="respond-h" className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <h2 id="respond-h" className="text-base font-semibold text-gray-900">Your answer</h2>
      {answer && (
        <p role="status" className={`mt-2 rounded-md px-3 py-2 text-sm ${answer.response === 'approved' ? 'bg-green-50 text-green-900' : 'bg-amber-50 text-amber-900'}`}>
          {answer.response === 'approved' ? 'You approved this quote' : 'You asked for changes'} on{' '}
          {new Date(answer.at).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}. Your sales rep has been told
          {answer.response === 'approved' ? ' and will place the order.' : ' and will send an updated quote.'}
        </p>
      )}
      {mode ? (
        <div className="mt-3">
          <label htmlFor="quote-msg" className="block text-sm text-gray-700">
            {mode === 'approved' ? 'Anything to add? (optional)' : 'What would you like changed?'}
          </label>
          <textarea
            id="quote-msg"
            value={message}
            onChange={(e) => setMessage(e.target.value.slice(0, QUOTE_MESSAGE_MAX))}
            rows={3}
            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={busy || (mode === 'changes' && !message.trim())} onClick={() => send(mode)} className={`${btn} ${mode === 'approved' ? 'bg-green-700 text-white hover:bg-green-800' : 'bg-red-600 text-white hover:bg-red-700'}`}>
              {busy ? 'Sending…' : mode === 'approved' ? 'Send approval' : 'Send to my rep'}
            </button>
            <button type="button" disabled={busy} onClick={() => setMode(null)} className={`${btn} border border-gray-300 bg-white text-gray-700 hover:bg-gray-50`}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => setMode('approved')} className={`${btn} bg-green-700 text-white hover:bg-green-800`}>
            Approve this quote
          </button>
          <button type="button" onClick={() => setMode('changes')} className={`${btn} border border-gray-300 bg-white text-gray-800 hover:bg-gray-50`}>
            Ask for changes
          </button>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    </section>
  )
}
