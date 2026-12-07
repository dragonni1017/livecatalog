'use client'

import { Fragment, useState } from 'react'
import { formatQty } from '@/lib/order-units'
import { ageLabel, type SavedOrderFull, type SavedOrderSummary } from '@/lib/saved-orders'

const money = (c: number) => `$${(c / 100).toFixed(2)}`

// Filters run on the server (/admin/api/saved-orders) so "Show placed" can
// bring back the ones already submitted.
export default function SavedOrdersTable({ initial }: { initial: SavedOrderSummary[] }) {
  const [orders, setOrders] = useState(initial)
  const [role, setRole] = useState('')
  const [q, setQ] = useState('')
  const [placed, setPlaced] = useState(false)
  const [open, setOpen] = useState<Record<string, SavedOrderFull | 'loading' | 'error'>>({})
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [loading, setLoading] = useState(false)

  async function reload(e?: React.FormEvent) {
    e?.preventDefault()
    setLoading(true)
    setMsg(null)
    const sp = new URLSearchParams()
    if (role) sp.set('role', role)
    if (q.trim()) sp.set('q', q.trim())
    if (placed) sp.set('submitted', '1')
    const res = await fetch(`/admin/api/saved-orders?${sp}`).catch(() => null)
    const data = res ? await res.json().catch(() => ({})) : {}
    setLoading(false)
    if (!res?.ok) return setMsg({ ok: false, text: data.error ?? 'Could not load.' })
    setOrders(data.orders)
  }

  async function toggle(id: string) {
    if (open[id]) {
      setOpen((o) => {
        const rest = { ...o }
        delete rest[id]
        return rest
      })
      return
    }
    setOpen((o) => ({ ...o, [id]: 'loading' }))
    const res = await fetch(`/admin/api/saved-orders/${id}`).catch(() => null)
    const data = res ? await res.json().catch(() => ({})) : {}
    setOpen((o) => ({ ...o, [id]: res?.ok ? (data.order as SavedOrderFull) : 'error' }))
  }

  async function remove(o: SavedOrderSummary) {
    if (!window.confirm(`Delete the saved order "${o.label}" (${o.owner_email})? This can't be undone.`)) return
    const res = await fetch(`/admin/api/saved-orders/${o.id}`, { method: 'DELETE' }).catch(() => null)
    if (!res?.ok && res?.status !== 404) return setMsg({ ok: false, text: 'Could not delete it.' })
    setOrders((list) => list.filter((x) => x.id !== o.id))
    setMsg({ ok: true, text: `Deleted "${o.label}".` })
  }

  return (
    <div className="mt-6">
      <form onSubmit={reload} className="flex flex-wrap items-end gap-3 rounded-lg border border-gray-200 bg-white p-3">
        <div>
          <label htmlFor="so-role" className="block text-xs font-medium text-gray-700">Saved by</label>
          <select id="so-role" value={role} onChange={(e) => setRole(e.target.value)} className="mt-1 rounded-md border border-gray-300 px-2 py-1.5 text-sm">
            <option value="">Anyone</option>
            <option value="customer">Customers</option>
            <option value="rep">Reps</option>
            <option value="admin">Admins</option>
          </select>
        </div>
        <div>
          <label htmlFor="so-q" className="block text-xs font-medium text-gray-700">Owner, customer or name</label>
          <input id="so-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} className="mt-1 w-64 rounded-md border border-gray-300 px-2 py-1.5 text-sm" />
        </div>
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={placed} onChange={(e) => setPlaced(e.target.checked)} />
          Include ones already placed
        </label>
        <button type="submit" disabled={loading} className="rounded-md bg-green-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50">
          {loading ? 'Loading…' : 'Filter'}
        </button>
      </form>

      <p role="status" aria-live="polite" className={`mt-2 text-sm ${msg?.ok ? 'text-green-700' : 'text-red-700'}`}>{msg?.text ?? ''}</p>

      {orders.length === 0 ? (
        <p className="mt-4 rounded-lg border border-gray-200 bg-white px-4 py-6 text-center text-sm text-gray-600">No saved orders match.</p>
      ) : (
        <div className="mt-2 overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="min-w-full text-sm">
            <caption className="sr-only">Saved orders</caption>
            <thead className="bg-gray-50 text-left text-xs uppercase text-gray-600">
              <tr>
                <th scope="col" className="px-3 py-2">Name</th>
                <th scope="col" className="px-3 py-2">Saved by</th>
                <th scope="col" className="px-3 py-2">For</th>
                <th scope="col" className="px-3 py-2">Items</th>
                <th scope="col" className="px-3 py-2">Last edited</th>
                <th scope="col" className="px-3 py-2">Status</th>
                <th scope="col" className="px-3 py-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {orders.map((o) => {
                const detail = open[o.id]
                return (
                  <Fragment key={o.id}>
                    <tr>
                      <td className="px-3 py-2 font-medium text-gray-900">{o.label}</td>
                      <td className="px-3 py-2 text-gray-700">{o.owner_email} <span className="text-xs text-gray-600">({o.owner_role})</span></td>
                      <td className="px-3 py-2 text-gray-700">{o.company || o.customer_email || '—'}</td>
                      <td className="px-3 py-2 text-gray-700">{o.item_count}</td>
                      <td className="px-3 py-2 text-gray-700" title={new Date(o.updated_at).toLocaleString()}>{ageLabel(o.updated_at)}</td>
                      <td className="px-3 py-2 text-gray-700">{o.submitted_reference ? `Placed as ${o.submitted_reference}` : 'Open'}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right">
                        <button type="button" onClick={() => toggle(o.id)} aria-expanded={!!detail} className="text-sm text-gray-800 underline hover:text-gray-950">
                          {detail ? 'Hide items' : 'Items'}
                        </button>
                        <button type="button" onClick={() => remove(o)} className="ml-3 text-sm text-red-700 underline hover:text-red-800" aria-label={`Delete ${o.label}`}>
                          Delete
                        </button>
                      </td>
                    </tr>
                    {detail && (
                      <tr>
                        <td colSpan={7} className="bg-gray-50 px-3 py-2">
                          {detail === 'loading' ? (
                            <p className="text-sm text-gray-600">Loading…</p>
                          ) : detail === 'error' ? (
                            <p className="text-sm text-red-700">Could not load the items.</p>
                          ) : (
                            <ul className="space-y-1 text-sm text-gray-800">
                              {detail.items.map((i) => (
                                <li key={i.product_id}>
                                  <span className="font-mono text-xs text-gray-600">{i.product?.sku ?? i.product_id}</span>{' '}
                                  {i.product?.name ?? 'Deleted product'} · {formatQty(i.qty, i.unit, i.unit_size)}
                                  {i.custom_price_cents ? ` · custom ${money(i.custom_price_cents)}` : ''}
                                  {!i.available && <span className="ml-1 text-amber-700">(no longer available)</span>}
                                </li>
                              ))}
                              {detail.notes && <li className="text-gray-700">Notes: {detail.notes}</li>}
                            </ul>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
