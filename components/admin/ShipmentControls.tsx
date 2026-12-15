'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { CARRIERS, MAX_SHIPMENTS, carrierLabel, trackingUrl, type Carrier, type Shipment } from '@/lib/shipments'

type Draft = { carrier: Carrier | ''; tracking: string; shipped_on: string }

const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
// No date in the first render: the server's "today" (UTC) can differ from the
// browser's. An empty date is saved as today's.
const blank = (): Draft => ({ carrier: '', tracking: '', shipped_on: '' })

/** Admin order page: the packages an order went out in (migration 0116). */
export default function ShipmentControls({ id, initial }: { id: string; initial: Shipment[] }) {
  const router = useRouter()
  const [saved, setSaved] = useState<Shipment[]>(initial)
  const [rows, setRows] = useState<Draft[]>(() => (initial.length ? initial.map((s) => ({ ...s, tracking: s.tracking ?? '' })) : [blank()]))
  const [notify, setNotify] = useState(true)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const set = (i: number, patch: Partial<Draft>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  // An untouched blank row (no carrier, no tracking) isn't a package.
  const filled = rows.filter((r) => r.carrier || r.tracking.trim())

  async function save() {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/admin/api/orders/shipments', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, shipments: filled.map((r) => ({ ...r, shipped_on: r.shipped_on || today() })), notify }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMsg({ ok: false, text: data.error ?? 'Could not save' })
        return
      }
      setSaved(data.shipments)
      setRows(data.shipments.length ? data.shipments.map((s: Shipment) => ({ ...s, tracking: s.tracking ?? '' })) : [blank()])
      setMsg({
        ok: true,
        text: data.added ? `Saved. ${data.emailed ? 'Customer emailed.' : 'No email sent.'}` : 'Saved.',
      })
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  const input = 'rounded-md border border-gray-300 px-2 py-1.5 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500'
  return (
    <div>
      {saved.length > 0 && (
        <ul className="mb-3 space-y-1 text-sm text-gray-800">
          {saved.map((s, i) => {
            const url = trackingUrl(s)
            return (
              <li key={i}>
                {carrierLabel(s.carrier)} {s.tracking && (url ? <a href={url} target="_blank" rel="noreferrer" className="font-mono text-red-600 underline hover:text-red-700">{s.tracking}</a> : <span className="font-mono">{s.tracking}</span>)}{' '}
                <span className="text-gray-500">· shipped {s.shipped_on}</span>
                {s.label_url && (
                  <>
                    {' · '}
                    <a href={s.label_url} target="_blank" rel="noreferrer" className="text-red-600 underline hover:text-red-700">Label</a>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <select aria-label={`Package ${i + 1} carrier`} value={r.carrier} onChange={(e) => set(i, { carrier: e.target.value as Carrier })} className={input}>
              <option value="">Carrier…</option>
              {CARRIERS.map((c) => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </select>
            <input
              aria-label={`Package ${i + 1} tracking number`}
              placeholder={CARRIERS.find((c) => c.value === r.carrier)?.needsTracking === false ? 'Tracking (optional)' : 'Tracking number'}
              value={r.tracking}
              onChange={(e) => set(i, { tracking: e.target.value })}
              className={`${input} min-w-0 flex-1 font-mono`}
            />
            <input aria-label={`Package ${i + 1} ship date`} type="date" value={r.shipped_on} onChange={(e) => set(i, { shipped_on: e.target.value })} className={input} />
            <button
              type="button"
              onClick={() => setRows((x) => (x.length > 1 ? x.filter((_, j) => j !== i) : [blank()]))}
              className="text-sm text-gray-600 underline hover:text-red-700"
            >
              Remove
            </button>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {rows.length < MAX_SHIPMENTS && (
          <button type="button" onClick={() => setRows((x) => [...x, blank()])} className="text-sm text-gray-700 underline hover:text-red-700">
            + Another package
          </button>
        )}
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500" />
          Email the customer about new packages
        </label>
        <button
          type="button"
          disabled={busy || (filled.length === 0 && saved.length === 0)}
          onClick={save}
          className="rounded-md bg-red-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
        >
          {busy ? 'Saving…' : saved.length ? 'Save shipping' : 'Mark shipped'}
        </button>
      </div>
      {msg && <p role="status" className={`mt-2 text-sm ${msg.ok ? 'text-green-700' : 'text-red-700'}`}>{msg.text}</p>}
    </div>
  )
}
