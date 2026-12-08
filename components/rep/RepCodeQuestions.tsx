'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { RepCodeAnswer, RepCodeQuestion } from '@/lib/rep-code-questions'

// "Is this you?" on the rep home page (migration 0109, lib/rep-code-questions.ts):
// QuickBooks Rep codes that could be this rep. A yes waits for the office to
// approve it on Customer sales reps; then that code's customers show up here.
export default function RepCodeQuestions({ questions, waiting }: { questions: RepCodeQuestion[]; waiting: RepCodeAnswer[] }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  async function send(code: string, answer: 'yes' | 'no' | 'undo') {
    setBusy(code); setError(null); setDone(null)
    try {
      const res = await fetch('/rep/api/code-answers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, answer }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not save your answer.')
      setDone(answer === 'yes' ? `Thanks. The office will confirm ${code} is you.` : answer === 'no' ? `Noted: ${code} isn't you.` : `Took back your answer for ${code}.`)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save your answer.')
    } finally {
      setBusy(null)
    }
  }

  if (!questions.length && !waiting.length && !done) return null
  return (
    <section aria-labelledby="codes-h" className="mb-8 rounded-xl border border-blue-200 bg-blue-50/60 p-4">
      <h2 id="codes-h" className="text-base font-semibold text-gray-900">Which QuickBooks Rep code is yours?</h2>
      <p className="mt-1 text-sm text-gray-700">
        Each QuickBooks customer carries a Rep code. Tell us which are you, and once the office confirms, those customers appear under My customers.
      </p>
      {questions.length > 0 && (
        <ul aria-label="Rep codes to answer" className="mt-3 space-y-2">
          {questions.map((q) => (
            <li key={q.code} className="rounded-lg border border-gray-200 bg-white p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-gray-900">
                  <span className="font-mono font-semibold">{q.code}</span>
                  {q.name ? <> is <span className="font-semibold">{q.name}</span> in QuickBooks</> : ' (no name in QuickBooks)'}
                  <span className="text-gray-600"> · {q.customers.toLocaleString()} customer{q.customers === 1 ? '' : 's'}</span>
                </p>
                <span className="flex gap-2">
                  <button type="button" onClick={() => send(q.code, 'yes')} disabled={busy !== null} aria-label={`Yes, ${q.code} is me`} className="rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50">
                    Yes, that&apos;s me
                  </button>
                  <button type="button" onClick={() => send(q.code, 'no')} disabled={busy !== null} aria-label={`No, ${q.code} is not me`} className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50">
                    Not me
                  </button>
                </span>
              </div>
              {q.examples.length > 0 && <p className="mt-1 text-xs text-gray-600">For example: {q.examples.join(', ')}</p>}
            </li>
          ))}
        </ul>
      )}
      {waiting.length > 0 && (
        <div className="mt-3 text-sm text-gray-800">
          <p className="font-medium">Waiting for the office to confirm:</p>
          <ul aria-label="Your answers waiting on the office" className="mt-1 space-y-1">
            {waiting.map((a) => (
              <li key={a.code} className="flex flex-wrap items-center gap-x-2">
                <span><span className="font-mono font-semibold">{a.code}</span>{a.qbName ? ` (${a.qbName})` : ''}</span>
                <button type="button" onClick={() => send(a.code, 'undo')} disabled={busy !== null} aria-label={`Take back your answer for ${a.code}`} className="text-xs font-medium text-red-700 underline hover:text-red-800 disabled:opacity-50">
                  Take back
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {done && <p role="status" className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800">{done}</p>}
      {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
    </section>
  )
}
