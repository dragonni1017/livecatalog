'use client'

import { useState } from 'react'
import { HONEYPOT_FIELD } from '@/lib/newsletter'

// Footer signup for new-arrival news (/api/newsletter, migration 0110).
// Nothing is emailed yet, so the copy promises no schedule.
export default function NewsletterSignup() {
  const [email, setEmail] = useState('')
  const [trap, setTrap] = useState('')
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle')
  const [error, setError] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (state === 'busy') return
    setState('busy')
    setError(null)
    try {
      const res = await fetch('/api/newsletter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, [HONEYPOT_FIELD]: trap }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || 'Could not sign you up just now. Please try again.')
        setState('idle')
        return
      }
      setState('done')
    } catch {
      setError('Could not sign you up just now. Please try again.')
      setState('idle')
    }
  }

  return (
    <section aria-labelledby="newsletter-h" className="sm:max-w-md">
      <h2 id="newsletter-h" className="text-sm font-semibold text-gray-900">New arrivals by email</h2>
      {state === 'done' ? (
        <p role="status" className="mt-1 text-sm text-green-700">Thanks, you&apos;re on the list.</p>
      ) : (
        <form onSubmit={submit} className="mt-2">
          <p className="mb-2 text-xs text-gray-600">Hear about new products. We only use your email for product news.</p>
          <div className="flex gap-2">
            <label htmlFor="newsletter-email" className="sr-only">Email for new-arrival news</label>
            <input
              id="newsletter-email"
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@yourstore.com"
              className="min-w-0 flex-1 rounded-md border border-gray-300 px-3 py-2 text-base text-gray-900 placeholder-gray-500 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500 sm:text-sm"
            />
            {/* Honeypot: hidden from people and screen readers, filled by bots. */}
            <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
              <label>
                Website
                <input type="text" tabIndex={-1} autoComplete="off" name={HONEYPOT_FIELD} value={trap} onChange={(e) => setTrap(e.target.value)} />
              </label>
            </div>
            <button
              type="submit"
              disabled={state === 'busy'}
              className="rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
            >
              {state === 'busy' ? 'Signing up…' : 'Sign up'}
            </button>
          </div>
          <p role="alert" className="mt-1 text-xs text-red-700">{error ?? ''}</p>
        </form>
      )}
    </section>
  )
}
