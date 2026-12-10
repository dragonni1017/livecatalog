'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { OrderStatus } from '@/lib/types'
import { readApiError } from '@/lib/admin-fetch'

const OPTIONS: { value: OrderStatus; label: string; active: string }[] = [
  { value: 'new', label: 'New', active: 'bg-blue-600 text-white' },
  { value: 'contacted', label: 'Contacted', active: 'bg-amber-700 text-white' },
  { value: 'converted', label: 'Converted', active: 'bg-green-700 text-white' },
  { value: 'lost', label: 'Lost', active: 'bg-gray-600 text-white' },
]

interface Props {
  id: string
  initialStatus: OrderStatus
  /** Flagged "Before converting" rows (lib/order-checklist.ts): Converted asks to confirm when there are any. */
  convertFlags?: string[]
}

export default function OrderStatusControls({ id, initialStatus, convertFlags = [] }: Props) {
  const router = useRouter()
  const [status, setStatus] = useState<OrderStatus>(initialStatus)
  const [pending, setPending] = useState<OrderStatus | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function update(next: OrderStatus) {
    if (next === status || pending) return
    if (
      next === 'converted' &&
      convertFlags.length > 0 &&
      !window.confirm(
        [
          `Before converting, ${convertFlags.length === 1 ? 'this was' : 'these were'} flagged:`,
          ...convertFlags.map((f) => `• ${f}`),
          '',
          'Converting takes the stock out and sends the order to QuickBooks. Convert anyway?',
        ].join('\n'),
      )
    ) {
      return
    }
    const prev = status
    setPending(next)
    setError(null)
    setStatus(next) // optimistic
    try {
      const res = await fetch('/admin/api/orders', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status: next }),
      })
      const err = await readApiError(res, 'Couldn’t update. Please try again.')
      if (err) {
        setStatus(prev) // revert
        setError(err)
        return
      }
      router.refresh() // re-pull status_changed_at etc. from the server
    } catch {
      setStatus(prev) // revert
      setError('Couldn’t update. Please try again.')
    } finally {
      setPending(null)
    }
  }

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {OPTIONS.map((opt) => {
          const isCurrent = status === opt.value
          return (
            <button
              key={opt.value}
              onClick={() => update(opt.value)}
              disabled={pending !== null}
              className={
                'rounded-md px-3 py-1.5 text-sm font-semibold transition-colors disabled:opacity-50 ' +
                (isCurrent ? opt.active : 'bg-gray-100 text-gray-600 hover:bg-gray-200')
              }
            >
              {pending === opt.value ? '…' : opt.label}
            </button>
          )
        })}
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
    </div>
  )
}
