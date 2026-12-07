'use client'

import { useState } from 'react'

export interface AccountInfo {
  /** null = never signed in */
  lastSignInAt: string | null
  staff: boolean
}

const fmt = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

// "Website account" cell on /admin/customers: whether this email can sign in
// yet, and a button that sends a set-password link (app/admin/api/customers/invite).
// No account: the invite creates it. Has one: the same button sends a
// "set or reset your password" email instead, and says so.
export default function InviteCell({ email, account, lastInviteAt, compact = false }: {
  email: string
  account: AccountInfo | null
  lastInviteAt: string | null
  /** Status only (edit row). */
  compact?: boolean
}) {
  const [state, setState] = useState<{ account: AccountInfo | null; sentAt: string | null }>({ account, sentAt: lastInviteAt })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const status = state.account
    ? state.account.staff
      ? 'Staff account'
      : state.account.lastSignInAt
        ? `Signed in ${fmt(state.account.lastSignInAt)}`
        : 'Has account, never signed in'
    : 'No account yet'

  async function send() {
    const hasAccount = !!state.account
    const question = hasAccount
      ? `${email} already has an account. Email them a link to set a new password?`
      : `Create a website account for ${email} and email them a link to set their password?`
    if (!confirm(question)) return
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/admin/api/customers/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not send the invite.')
      const now = new Date().toISOString()
      setState({ account: state.account ?? { lastSignInAt: null, staff: false }, sentAt: now })
      setMessage({ ok: true, text: json.mode === 'created' ? 'Account created, invite sent' : 'Password link sent' })
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'Could not send the invite.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="text-xs">
      <span className="text-gray-700">{status}</span>
      {state.sentAt && <span className="block text-gray-500">Invite sent {fmt(state.sentAt)}</span>}
      {!compact && !state.account?.staff && (
        <button
          type="button"
          onClick={send}
          disabled={busy}
          aria-label={`${state.account ? 'Send password link to' : 'Send invite to'} ${email}`}
          className="mt-1 block rounded border border-gray-300 px-2 py-0.5 font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          {busy ? 'Sending…' : state.account ? 'Send password link' : 'Send invite'}
        </button>
      )}
      {message && (
        <span role={message.ok ? 'status' : 'alert'} className={`mt-1 block ${message.ok ? 'text-green-700' : 'text-red-700'}`}>
          {message.text}
        </span>
      )}
    </div>
  )
}
