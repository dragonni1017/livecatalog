'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

// /admin/emails: sends one test to the signed-in admin, the way order emails go out.
export default function SendTestEmailButton() {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ tone: 'ok' | 'warn' | 'bad'; text: string } | null>(null)

  async function send() {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/admin/api/emails', { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.how === 'sent') setMsg({ tone: 'ok', text: `Sent to ${data.to} from ${data.from}. Check that inbox.` })
      else if (res.ok) setMsg({ tone: 'warn', text: `Sent to ${data.to}, but the mail server refused ${data.asked} as the sender, so it went from ${data.from}. Fix SALES_ALERT_FROM in Vercel (see below).` })
      else setMsg({ tone: 'bad', text: data.error ?? `Failed (${res.status})` })
      router.refresh()
    } catch {
      setMsg({ tone: 'bad', text: 'Network error. Please try again.' })
    } finally {
      setBusy(false)
    }
  }

  const color = msg?.tone === 'ok' ? 'text-green-700' : msg?.tone === 'warn' ? 'text-amber-800' : 'text-red-700'
  return (
    <div>
      <button type="button" onClick={send} disabled={busy} className="rounded-lg bg-gray-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-gray-700 disabled:opacity-50">
        {busy ? 'Sending…' : 'Send test email'}
      </button>
      {msg && <p className={`mt-2 text-sm ${color}`}>{msg.text}</p>}
    </div>
  )
}
