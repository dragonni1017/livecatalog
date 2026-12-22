'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'
import type { PoLine, PoOrder } from '@/lib/purchase-orders-db'
import type { ReceiptView } from '@/lib/po-receiving'

// One purchase order (docs/PURCHASE-ORDERS-PLAN.md phase 2): edit while a
// draft, Mark sent (then it counts as stock on order), close lines short,
// cancel, download the supplier's sheet. Saves through
// /admin/api/purchase-orders/<id>; nothing leaves the app.

const STATUS_LABEL: Record<PoOrder['status'], string> = {
  draft: 'Draft', sent: 'Sent', partly_received: 'Partly received', received: 'Received', cancelled: 'Cancelled',
}
const STATUS_STYLE: Record<PoOrder['status'], string> = {
  draft: 'bg-gray-100 text-gray-700', sent: 'bg-blue-100 text-blue-800', partly_received: 'bg-amber-100 text-amber-800',
  received: 'bg-green-100 text-green-800', cancelled: 'bg-gray-100 text-gray-500',
}

const dollars = (cents: number | null) => (cents == null ? '' : (cents / 100).toFixed(2))
const n = (x: number) => x.toLocaleString('en-US')

export default function PurchaseOrderEditor({ order, lines, receipts = {} }: { order: PoOrder; lines: PoLine[]; receipts?: Record<string, ReceiptView[]> }) {
  const router = useRouter()
  const draft = order.status === 'draft'
  const open = order.status === 'sent' || order.status === 'partly_received'
  const [supplier, setSupplier] = useState(order.supplier)
  const [expected, setExpected] = useState(order.expected_at ?? '')
  const [notes, setNotes] = useState(order.notes)
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, String(l.case_pieces ? l.cases ?? 0 : l.pieces)])))
  const [price, setPrice] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, dollars(l.unit_price_cents)])))
  const [removed, setRemoved] = useState<Set<string>>(new Set())
  const [addSku, setAddSku] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null)

  const shown = lines.filter((l) => !removed.has(l.id))
  const pieces = (l: PoLine) => {
    const v = Math.max(0, Math.floor(Number(qty[l.id]) || 0))
    return l.case_pieces ? v * l.case_pieces : v
  }
  const totalCases = shown.reduce((s, l) => s + (l.case_pieces ? Math.max(0, Math.floor(Number(qty[l.id]) || 0)) : 0), 0)
  const totalPieces = shown.reduce((s, l) => s + (draft ? pieces(l) : l.pieces), 0)

  async function post(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const res = await fetch(`/admin/api/purchase-orders/${order.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const err = await readApiError(res, 'Could not save.')
    if (err) { setMessage({ text: err, ok: false }); return null }
    return (await res.json()) as Record<string, unknown>
  }

  function saveBody() {
    const body: Record<string, unknown> = { action: 'save', supplier, expectedAt: expected || null, notes }
    if (draft) {
      body.lines = shown.map((l) => {
        const p = price[l.id].trim()
        const cents = p === '' ? null : Math.round(Number(p) * 100)
        return { id: l.id, ...(l.case_pieces ? { cases: Number(qty[l.id]) || 0 } : { pieces: Number(qty[l.id]) || 0 }), unitPriceCents: Number.isFinite(cents) ? cents : null }
      })
      body.remove = [...removed]
    }
    return body
  }

  async function run(what: string, fn: () => Promise<boolean>) {
    setBusy(what)
    setMessage(null)
    try {
      if (await fn()) router.refresh()
    } catch {
      setMessage({ text: 'Network error. Reload before trying again.', ok: false })
    } finally {
      setBusy(null)
    }
  }

  const save = () => run('save', async () => {
    const ok = await post(saveBody())
    if (ok) { setMessage({ text: 'Saved.', ok: true }); setRemoved(new Set()) }
    return !!ok
  })
  const send = () => run('send', async () => {
    const lineCount = shown.filter((l) => pieces(l) > 0).length
    if (!window.confirm(`Mark ${order.ref} as sent to the supplier?\n\n${lineCount} product${lineCount === 1 ? '' : 's'}, ${n(totalPieces)} pieces. From now on they count as stock on order in the reorder report, and the lines can't be edited.`)) return false
    if (!(await post(saveBody()))) return false
    const ok = await post({ action: 'send' })
    if (ok) setMessage({ text: 'Marked sent.', ok: true })
    return !!ok
  })
  const add = () => run('add', async () => {
    if (!(await post(saveBody()))) return false
    const ok = await post({ action: 'add', sku: addSku })
    if (ok) setAddSku('')
    return !!ok
  })
  const cancel = () => run('cancel', async () => {
    if (!window.confirm(`Cancel ${order.ref}? It stops counting as stock on order.`)) return false
    return !!(await post({ action: 'cancel' }))
  })
  const del = () => run('delete', async () => {
    if (!window.confirm(`Delete draft ${order.ref}?`)) return false
    if (await post({ action: 'delete' })) router.push('/admin/purchase-orders')
    return false
  })
  const closeShort = (l: PoLine) => run(`close-${l.id}`, async () => {
    if (!window.confirm(`Close ${l.sku} short? The ${n(l.remaining)} pieces still to come stop counting as on order.`)) return false
    return !!(await post({ action: 'close_short', lineId: l.id }))
  })

  const input = 'rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900 disabled:bg-gray-50 disabled:text-gray-600'
  const th = 'px-3 py-2 text-left text-xs font-semibold text-gray-600'
  const td = 'px-3 py-2 text-sm text-gray-800'
  const btn = 'rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50'
  const editable = order.status !== 'cancelled'

  return (
    <div>
      <div className="mt-1 flex flex-wrap items-baseline gap-3">
        <h1 className="font-mono text-2xl font-bold text-gray-900">{order.ref}</h1>
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_STYLE[order.status]}`}>{STATUS_LABEL[order.status]}</span>
      </div>
      <p className="mt-1 text-xs text-gray-600">
        Started by {order.created_by} · {new Date(order.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
        {order.sent_at && <> · sent {new Date(order.sent_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</>}
      </p>

      <div className="mt-4 grid gap-3 rounded-lg border border-gray-200 bg-white p-3 sm:grid-cols-3">
        <div>
          <label htmlFor="po-supplier" className="block text-xs font-medium text-gray-600">Supplier</label>
          <input id="po-supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)} disabled={!editable} maxLength={120} className={`${input} w-full`} />
        </div>
        <div>
          <label htmlFor="po-expected" className="block text-xs font-medium text-gray-600">Expected on the shelf</label>
          <input id="po-expected" type="date" value={expected} onChange={(e) => setExpected(e.target.value)} disabled={!editable} className={`${input} w-full`} />
        </div>
        <div className="sm:col-span-3">
          <label htmlFor="po-notes" className="block text-xs font-medium text-gray-600">Notes (printed on the sheet)</label>
          <textarea id="po-notes" value={notes} onChange={(e) => setNotes(e.target.value)} disabled={!editable} rows={2} maxLength={2000} className={`${input} w-full`} />
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {editable && <button type="button" onClick={save} disabled={!!busy} className={btn}>{busy === 'save' ? 'Saving…' : 'Save'}</button>}
        {draft && <button type="button" onClick={send} disabled={!!busy || totalPieces === 0} className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50">{busy === 'send' ? 'Saving…' : 'Mark sent'}</button>}
        <a href={`/admin/api/purchase-orders/${order.id}/sheet`} className={btn}>Download order sheet (.xlsx)</a>
        {(draft || (open && lines.every((l) => l.received_pieces === 0))) && <button type="button" onClick={cancel} disabled={!!busy} className={btn}>Cancel order</button>}
        {draft && <button type="button" onClick={del} disabled={!!busy} className={`${btn} text-red-700`}>Delete draft</button>}
      </div>
      {message && <p role="status" className={`mt-3 rounded-md px-3 py-2 text-sm ${message.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`}>{message.text}</p>}

      <p className="mt-4 text-sm text-gray-800">
        {n(shown.length)} product{shown.length === 1 ? '' : 's'} · {n(totalCases)} cases · {n(totalPieces)} pieces
        {!draft && <> · {n(lines.reduce((s, l) => s + l.received_pieces, 0))} received · {n(lines.reduce((s, l) => s + l.remaining, 0))} still to come</>}
      </p>
      <div className="mt-2 overflow-x-auto rounded-lg border border-gray-200 bg-white">
        <table className="min-w-full">
          <caption className="sr-only">Products on {order.ref}</caption>
          <thead className="bg-gray-50">
            <tr>
              <th scope="col" className={th}>Product</th>
              <th scope="col" className={`${th} text-right`}>Order</th>
              <th scope="col" className={`${th} text-right`}>Pieces</th>
              <th scope="col" className={`${th} text-right`}>Price ($)</th>
              {!draft && <th scope="col" className={`${th} text-right`}>Received</th>}
              {!draft && <th scope="col" className={`${th} text-right`}>To come</th>}
              <th scope="col" className={th}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {shown.map((l) => (
              <tr key={l.id}>
                <td className={td}>
                  <span className="text-gray-900">{l.name}</span>
                  <span className="ml-2 font-mono text-xs text-gray-600">{l.sku}</span>
                  {l.closed_short_at && <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-700">closed short</span>}
                  {(receipts[l.id] ?? []).map((r) => (
                    <span key={`${r.shipment_id}-${r.received_at}`} className="mt-0.5 block text-xs text-green-800">
                      Received {n(r.pieces)} from {r.container} on {new Date(r.received_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                    </span>
                  ))}
                </td>
                <td className={`${td} whitespace-nowrap text-right`}>
                  {draft ? (
                    <>
                      <input type="number" min={0} step={1} inputMode="numeric" value={qty[l.id]} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })}
                        aria-label={`${l.case_pieces ? 'Cases' : 'Pieces'} of ${l.sku}`} className={`${input} w-20 text-right`} />
                      <span className="ml-1 text-xs text-gray-600">{l.case_pieces ? 'cs' : 'pcs'}</span>
                    </>
                  ) : l.case_pieces ? `${n(l.cases ?? 0)} cs` : '—'}
                </td>
                <td className={`${td} text-right`}>
                  {n(draft ? pieces(l) : l.pieces)}
                  {l.case_pieces && <span className="block text-xs text-gray-600">{l.case_pieces}/cs</span>}
                </td>
                <td className={`${td} text-right`}>
                  {draft ? (
                    <input type="number" min={0} step={0.01} inputMode="decimal" value={price[l.id]} onChange={(e) => setPrice({ ...price, [l.id]: e.target.value })}
                      aria-label={`Price per ${l.case_pieces ? 'case' : 'piece'} of ${l.sku}`} className={`${input} w-24 text-right`} />
                  ) : dollars(l.unit_price_cents) || '—'}
                  <span className="ml-1 text-xs text-gray-600">/{l.case_pieces ? 'cs' : 'pc'}</span>
                </td>
                {!draft && <td className={`${td} text-right`}>{n(l.received_pieces)}</td>}
                {!draft && <td className={`${td} text-right`}>{n(l.remaining)}</td>}
                <td className={`${td} whitespace-nowrap text-right`}>
                  {draft && <button type="button" onClick={() => setRemoved(new Set([...removed, l.id]))} className="text-sm text-red-700 hover:underline">Remove<span className="sr-only"> {l.sku}</span></button>}
                  {open && l.remaining > 0 && (
                    <button type="button" onClick={() => closeShort(l)} disabled={!!busy} className="text-sm text-gray-700 hover:underline disabled:opacity-50">Close short<span className="sr-only"> {l.sku}</span></button>
                  )}
                </td>
              </tr>
            ))}
            {shown.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-sm text-gray-600">No products on this order.</td></tr>}
          </tbody>
        </table>
      </div>
      {removed.size > 0 && <p className="mt-2 text-sm text-amber-800">{removed.size} removed: press Save to keep it.</p>}

      {draft && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <div>
            <label htmlFor="po-add" className="block text-xs font-medium text-gray-600">Add a product by SKU</label>
            <input id="po-add" value={addSku} onChange={(e) => setAddSku(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && addSku.trim()) add() }} maxLength={60} className={`${input} w-48 font-mono`} />
          </div>
          <button type="button" onClick={add} disabled={!!busy || !addSku.trim()} className={btn}>{busy === 'add' ? 'Adding…' : 'Add'}</button>
        </div>
      )}
    </div>
  )
}
