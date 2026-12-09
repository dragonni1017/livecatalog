'use client'

import { useState } from 'react'
import { readApiError, TRANSPORT_ERROR } from '@/lib/admin-fetch'
import { EVENT_LABEL, ORDER_EVENTS, type Delivery, type Endpoint, type OrderEvent } from '@/lib/webhook-events'

type DeliveryRow = Omit<Delivery, 'payload'>

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const btn = 'rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50'

export default function WebhooksManager({ initialEndpoints, initialDeliveries }: { initialEndpoints: Endpoint[]; initialDeliveries: DeliveryRow[] }) {
  const [endpoints, setEndpoints] = useState(initialEndpoints)
  const [deliveries, setDeliveries] = useState(initialDeliveries)
  const [url, setUrl] = useState('')
  const [description, setDescription] = useState('')
  const [events, setEvents] = useState<OrderEvent[]>([...ORDER_EVENTS])
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [shown, setShown] = useState<Set<string>>(new Set())
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  async function call(method: string, body: unknown, key: string): Promise<Record<string, unknown> | null> {
    setBusy(key)
    setMsg(null)
    try {
      const res = await fetch('/admin/api/webhooks', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const err = await readApiError(res, 'Something went wrong. Please try again.')
      if (err) {
        setMsg(err)
        return null
      }
      return (await res.json()) as Record<string, unknown>
    } catch {
      setMsg(TRANSPORT_ERROR)
      return null
    } finally {
      setBusy(null)
    }
  }

  async function refreshDeliveries() {
    try {
      const res = await fetch('/admin/api/webhooks')
      if (res.ok) setDeliveries(((await res.json()) as { deliveries: DeliveryRow[] }).deliveries)
    } catch {
      /* the list just stays as it was */
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault()
    const r = await call('POST', { url, description, events }, 'add')
    if (!r) return
    const ep = r.endpoint as Endpoint
    setEndpoints((l) => [...l, ep])
    setShown((s) => new Set(s).add(ep.id))
    setUrl('')
    setDescription('')
    setMsg('Added. Copy the secret into the receiving system, then send a test event.')
  }

  async function update(id: string, patch: Record<string, unknown>, key: string) {
    const r = await call('PATCH', { id, ...patch }, key)
    if (r) setEndpoints((l) => l.map((x) => (x.id === id ? (r.endpoint as Endpoint) : x)))
  }

  async function remove(id: string) {
    const r = await call('DELETE', { id }, `del-${id}`)
    setConfirmDelete(null)
    if (r) {
      setEndpoints((l) => l.filter((x) => x.id !== id))
      setDeliveries((l) => l.filter((d) => d.endpoint_id !== id))
    }
  }

  async function send(body: Record<string, unknown>, key: string, label: string) {
    const r = await call('POST', body, key)
    if (r) setMsg(r.ok ? `${label}: delivered (HTTP ${r.status}).` : `${label} failed: ${r.error}`)
    await refreshDeliveries()
  }

  const urlOf = new Map(endpoints.map((e) => [e.id, e.url]))

  return (
    <div className="mt-6 space-y-8">
      <p role="status" aria-live="polite" className="min-h-5 text-sm text-gray-800">{msg ?? ''}</p>

      <section aria-labelledby="wh-list-h">
        <h2 id="wh-list-h" className="text-lg font-semibold text-gray-900">Endpoints</h2>
        {endpoints.length === 0 && <p className="mt-2 text-sm text-gray-600">None yet.</p>}
        <ul className="mt-3 space-y-4">
          {endpoints.map((ep) => (
            <li key={ep.id} className="rounded-lg border border-gray-200 bg-white p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="break-all font-mono text-sm text-gray-900">{ep.url}</p>
                  {ep.description && <p className="text-sm text-gray-600">{ep.description}</p>}
                  <p className={`mt-1 text-xs font-semibold ${ep.active ? 'text-green-700' : 'text-gray-600'}`}>{ep.active ? 'On' : 'Off'}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={btn} disabled={!!busy || !ep.active} onClick={() => send({ action: 'test', id: ep.id }, `test-${ep.id}`, 'Test event')}>
                    {busy === `test-${ep.id}` ? 'Sending…' : 'Send test event'}
                  </button>
                  <button type="button" className={btn} disabled={!!busy} onClick={() => update(ep.id, { active: !ep.active }, `act-${ep.id}`)}>
                    {ep.active ? 'Turn off' : 'Turn on'}
                  </button>
                  {confirmDelete === ep.id ? (
                    <>
                      <button type="button" className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50" disabled={!!busy} onClick={() => remove(ep.id)}>Remove {ep.url}</button>
                      <button type="button" className={btn} onClick={() => setConfirmDelete(null)}>Keep</button>
                    </>
                  ) : (
                    <button type="button" className={btn} onClick={() => setConfirmDelete(ep.id)}>Remove</button>
                  )}
                </div>
              </div>
              <fieldset className="mt-3">
                <legend className="text-xs font-semibold text-gray-600">Events</legend>
                <div className="mt-1 flex flex-wrap gap-4">
                  {ORDER_EVENTS.map((ev) => (
                    <label key={ev} className="inline-flex items-center gap-1.5 text-sm text-gray-800">
                      <input
                        type="checkbox"
                        checked={ep.events.includes(ev)}
                        disabled={!!busy}
                        onChange={() => {
                          const next = ep.events.includes(ev) ? ep.events.filter((x) => x !== ev) : [...ep.events, ev]
                          void update(ep.id, { events: next }, `ev-${ep.id}`)
                        }}
                        className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
                      />
                      {EVENT_LABEL[ev]} <span className="font-mono text-xs text-gray-500">{ev}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                <span className="text-xs font-semibold text-gray-600">Signing secret</span>
                <code className="break-all rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-800">{shown.has(ep.id) ? ep.secret : `${ep.secret.slice(0, 10)}…`}</code>
                <button type="button" className="text-xs text-red-700 underline" onClick={() => setShown((s) => { const n = new Set(s); if (n.has(ep.id)) n.delete(ep.id); else n.add(ep.id); return n })}>
                  {shown.has(ep.id) ? 'Hide' : 'Show'}
                </button>
                <button type="button" className="text-xs text-red-700 underline" onClick={() => void navigator.clipboard?.writeText(ep.secret).then(() => setMsg('Secret copied.'))}>Copy</button>
                <button type="button" className="text-xs text-red-700 underline disabled:opacity-50" disabled={!!busy} onClick={() => update(ep.id, { rotateSecret: true }, `rot-${ep.id}`)}>New secret</button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="wh-add-h" className="rounded-lg border border-gray-200 bg-white p-4">
        <h2 id="wh-add-h" className="text-lg font-semibold text-gray-900">Add an endpoint</h2>
        <form onSubmit={add} className="mt-3 space-y-3">
          <div>
            <label htmlFor="wh-url" className="block text-xs font-medium text-gray-600">URL (https)</label>
            <input id="wh-url" type="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/hooks/lyusa" className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900" />
          </div>
          <div>
            <label htmlFor="wh-desc" className="block text-xs font-medium text-gray-600">What it is (optional)</label>
            <input id="wh-desc" type="text" maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Warehouse picking app" className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900" />
          </div>
          <fieldset>
            <legend className="text-xs font-medium text-gray-600">Events</legend>
            <div className="mt-1 flex flex-wrap gap-4">
              {ORDER_EVENTS.map((ev) => (
                <label key={ev} className="inline-flex items-center gap-1.5 text-sm text-gray-800">
                  <input type="checkbox" checked={events.includes(ev)} onChange={() => setEvents((l) => (l.includes(ev) ? l.filter((x) => x !== ev) : [...l, ev]))} className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500" />
                  {EVENT_LABEL[ev]}
                </label>
              ))}
            </div>
          </fieldset>
          <button type="submit" disabled={busy === 'add' || events.length === 0} className="rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50">
            {busy === 'add' ? 'Adding…' : 'Add endpoint'}
          </button>
        </form>
      </section>

      <section aria-labelledby="wh-del-h">
        <div className="flex items-center justify-between gap-3">
          <h2 id="wh-del-h" className="text-lg font-semibold text-gray-900">Recent deliveries</h2>
          <button type="button" className={btn} onClick={refreshDeliveries}>Refresh</button>
        </div>
        {deliveries.length === 0 ? (
          <p className="mt-2 text-sm text-gray-600">Nothing sent yet. Kept 30 days.</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-lg border border-gray-200 bg-white">
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-600">
                <tr>
                  <th scope="col" className="px-3 py-2">When</th>
                  <th scope="col" className="px-3 py-2">Event</th>
                  <th scope="col" className="px-3 py-2">To</th>
                  <th scope="col" className="px-3 py-2">Result</th>
                  <th scope="col" className="px-3 py-2"><span className="sr-only">Resend</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {deliveries.map((d) => (
                  <tr key={d.id}>
                    <td className="whitespace-nowrap px-3 py-2 text-gray-700">{when(d.last_attempt_at ?? d.created_at)}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-gray-800">{d.event}</td>
                    <td className="max-w-xs truncate px-3 py-2 font-mono text-xs text-gray-700">{urlOf.get(d.endpoint_id) ?? '—'}</td>
                    <td className={`px-3 py-2 ${d.status === 'sent' ? 'text-green-700' : d.status === 'failed' ? 'text-red-700' : 'text-gray-700'}`}>
                      {d.status === 'sent' ? `Sent (HTTP ${d.http_status})` : d.status === 'failed' ? `Failed: ${d.error ?? 'unknown'}` : 'Sending…'}
                      {d.attempts > 1 && <span className="ml-1 text-xs text-gray-600">({d.attempts} tries)</span>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {d.status !== 'pending' && (
                        <button type="button" className="text-xs text-red-700 underline disabled:opacity-50" disabled={!!busy} aria-label={`Resend ${d.event} from ${when(d.created_at)}`} onClick={() => send({ action: 'resend', deliveryId: d.id }, `re-${d.id}`, 'Resend')}>
                          Resend
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
