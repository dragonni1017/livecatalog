'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'
import { CLOSE_OLD_DAYS, waitingOlderThan } from '@/lib/order-age'
import type { OrderStatus } from '@/lib/types'

// "Close old requests" on Orders -> Needs follow-up: marks every quote
// request waiting more than N days as Lost WITHOUT emailing the customer
// (PATCH /admin/api/orders { status: 'lost', notify: false }, one by one, so
// each is audited exactly like the per-row "Close, no email -> Lost"). Lost
// doesn't touch stock or QuickBooks. Nothing happens without the confirm.

interface Row { id: string; reference_code: string; status: OrderStatus; dismissed_at: string | null; created_at: string }

export default function BulkCloseOld({ orders, nowIso }: { orders: Row[]; nowIso: string }) {
  const router = useRouter()
  const [days, setDays] = useState<number>(CLOSE_OLD_DAYS[0])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null)
  const old = useMemo(() => waitingOlderThan(orders, days, nowIso), [orders, days, nowIso])

  async function close() {
    if (!old.length) return
    const first = old.slice(0, 5).map((o) => o.reference_code).join(', ')
    if (!window.confirm(`Mark ${old.length} request${old.length === 1 ? '' : 's'} waiting over ${days} days as Lost?\n\n${first}${old.length > 5 ? ', …' : ''}\n\nNo email goes to the customers. Stock and QuickBooks aren't touched. Each can be reopened from its order page.`)) return
    setBusy(true)
    setMessage(null)
    let done = 0
    const failed: string[] = []
    for (const o of old) {
      try {
        const res = await fetch('/admin/api/orders', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: o.id, status: 'lost', notify: false }) })
        const err = await readApiError(res, 'Could not save.')
        if (err) failed.push(o.reference_code)
        else done++
      } catch {
        failed.push(o.reference_code)
      }
    }
    setBusy(false)
    setMessage(failed.length
      ? { text: `Closed ${done}; ${failed.length} failed (${failed.slice(0, 5).join(', ')}). Try again.`, ok: false }
      : { text: `Closed ${done} as Lost. No emails sent.`, ok: true })
    router.refresh()
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm">
      <label htmlFor="close-old-days" className="text-gray-700">Close requests waiting over</label>
      <select id="close-old-days" value={days} onChange={(e) => setDays(Number(e.target.value))} disabled={busy}
        className="rounded-md border border-gray-300 bg-white py-1 pl-2 pr-7 text-sm text-gray-900">
        {CLOSE_OLD_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}
      </select>
      <button type="button" onClick={close} disabled={busy || old.length === 0}
        className="rounded-md border border-gray-300 bg-white px-3 py-1 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50">
        {busy ? 'Closing…' : `Mark ${old.length} as Lost, no email`}
      </button>
      {message && <span role="status" className={message.ok ? 'text-green-800' : 'text-red-700'}>{message.text}</span>}
    </div>
  )
}
