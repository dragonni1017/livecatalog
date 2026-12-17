'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'
import type { CountView } from '@/lib/stock-count-db'

// The phone count screen (docs/STOCK-COUNT-PLAN.md phase 2). Made for a
// Bluetooth/USB scanner, which types the barcode and presses Enter: the scan
// box keeps focus, a scan jumps to that item's quantity box, Enter saves it
// and goes back to the scan box. Counting is blind: Erply's number isn't shown
// here (the review step shows it next to the count).

async function post(id: string, body: Record<string, unknown>) {
  const res = await fetch(`/admin/api/stock-count/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const err = await readApiError(res, 'Could not save.')
  return { err, data: err ? null : await res.json() }
}

export default function StockCountScreen({ count }: { count: CountView }) {
  const router = useRouter()
  const open = count.status === 'open'
  // Counts saved on this screen; everything else comes from the server (count.lines).
  const [saved, setSaved] = useState<Record<string, number>>({})
  const countedOf = (l: { id: string; counted_qty: number | null }) => (l.id in saved ? saved[l.id] : l.counted_qty)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [code, setCode] = useState('')
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [onlyLeft, setOnlyLeft] = useState(false)
  const [busy, setBusy] = useState(false)
  const scanRef = useRef<HTMLInputElement>(null)
  const qtyRefs = useRef(new Map<string, HTMLInputElement>())
  const pendingFocus = useRef<string | null>(null)

  // A line added by a scan arrives with the refresh: focus it then.
  useEffect(() => {
    const id = pendingFocus.current
    if (id && qtyRefs.current.get(id)) { pendingFocus.current = null; focusLine(id) }
  }, [count.lines])

  function focusLine(id: string) {
    setActive(id)
    const el = qtyRefs.current.get(id)
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el?.focus()
    el?.select()
  }

  async function scan(e: React.FormEvent) {
    e.preventDefault()
    const c = code.trim()
    if (!c) return
    setCode('')
    // Already on the list: jump at once, no trip to the server.
    const local = count.lines.find((l) => l.barcode === c || l.sku.toUpperCase() === c.toUpperCase())
    if (local) { setOnlyLeft(false); setMessage(null); focusLine(local.id); return }
    const { err, data } = await post(count.id, { action: 'scan', code: c })
    if (err) { setMessage({ text: err, ok: false }); scanRef.current?.focus(); return }
    const { lineId, added } = data as { lineId: string; added: boolean }
    setOnlyLeft(false)
    if (added) {
      setMessage({ text: `${c}: not on this list, added.`, ok: true })
      pendingFocus.current = lineId
      router.refresh()
    } else {
      setMessage(null)
      focusLine(lineId)
    }
  }

  async function save(lineId: string, value: number) {
    const { err } = await post(count.id, { action: 'count', lineId, counted: value })
    if (err) { setMessage({ text: err, ok: false }); return false }
    setSaved((c) => ({ ...c, [lineId]: value }))
    setDraft((d) => { const n = { ...d }; delete n[lineId]; return n })
    setActive(null)
    setMessage(null)
    scanRef.current?.focus()
    return true
  }

  function saveDraft(lineId: string) {
    const raw = (draft[lineId] ?? '').trim()
    if (raw === '') return
    const n = Number(raw)
    if (!Number.isInteger(n) || n < 0) return setMessage({ text: 'Enter a whole number, 0 or more.', ok: false })
    void save(lineId, n)
  }

  async function finish(action: 'submit' | 'cancel') {
    const left = count.lines.filter((l) => countedOf(l) == null).length
    const ask = action === 'submit'
      ? left ? `${left} item${left === 1 ? ' is' : 's are'} not counted. They'll be left out (Erply unchanged for them). Submit for review?` : 'Submit this count for review?'
      : 'Cancel this count? Nothing is sent to Erply.'
    if (!window.confirm(ask)) return
    setBusy(true)
    const { err } = await post(count.id, { action })
    setBusy(false)
    if (err) return setMessage({ text: err, ok: false })
    router.push('/admin/count')
    router.refresh()
  }

  const done = count.lines.filter((l) => countedOf(l) != null).length
  const lines = onlyLeft ? count.lines.filter((l) => countedOf(l) == null) : count.lines

  return (
    <div>
      <div className="sticky top-0 z-10 -mx-4 border-b border-gray-200 bg-gray-50/95 px-4 pb-3 pt-2 backdrop-blur">
        <div className="flex items-baseline justify-between gap-3">
          <h1 className="font-mono text-xl font-bold text-gray-900">{count.label}</h1>
          <span className="text-sm font-semibold text-gray-700">{done} of {count.lines.length} counted</span>
        </div>
        {open ? (
          <form onSubmit={scan} className="mt-2">
            <label htmlFor="scan" className="sr-only">Scan a barcode or type a SKU</label>
            <input
              id="scan" ref={scanRef} autoFocus value={code} onChange={(e) => setCode(e.target.value)}
              placeholder="Scan a barcode or type a SKU, then Enter" autoComplete="off" autoCapitalize="characters"
              className="w-full rounded-lg border-2 border-gray-900 bg-white px-3 py-3 font-mono text-base text-gray-900"
            />
          </form>
        ) : (
          <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {count.status === 'submitted' ? 'Submitted: ready for review. Review and apply come in the next step.' : `This count is ${count.status}.`}
          </p>
        )}
        {message && <p role="status" className={`mt-2 text-sm ${message.ok ? 'text-green-700' : 'text-red-600'}`}>{message.text}</p>}
        <label className="mt-2 flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={onlyLeft} onChange={(e) => setOnlyLeft(e.target.checked)} className="h-4 w-4" />
          Only not counted ({count.lines.length - done})
        </label>
      </div>

      <ul className="mt-3 space-y-2">
        {lines.map((l) => {
          const value = countedOf(l)
          return (
            <li key={l.id} className={`rounded-xl border bg-white p-3 ${active === l.id ? 'border-gray-900 ring-2 ring-gray-900' : value != null ? 'border-green-200' : 'border-gray-200'}`}>
              <div className="flex gap-3">
                {l.image_url
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={l.image_url.replace('/upload/', '/upload/f_auto,q_auto,w_120,h_120,c_pad,b_white/')} alt="" width={56} height={56} className="h-14 w-14 shrink-0 rounded object-contain" />
                  : <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded bg-gray-100 text-[10px] text-gray-500">No photo</span>}
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-sm font-semibold text-gray-900">{l.sku}{l.added_in_count && <span className="ml-2 rounded bg-blue-100 px-1.5 py-0.5 font-sans text-[11px] font-semibold text-blue-800">added here</span>}</div>
                  <div className="truncate text-sm text-gray-700">{l.name}</div>
                  {l.barcode && <div className="font-mono text-xs text-gray-500">{l.barcode}</div>}
                </div>
                {value != null && active !== l.id && <div className="text-right"><div className="text-2xl font-bold text-gray-900">{value}</div><div className="text-[11px] text-green-700">counted</div></div>}
              </div>
              {open && (
                <div className="mt-2 flex items-center gap-2">
                  <label htmlFor={`qty-${l.id}`} className="sr-only">Count for {l.sku}</label>
                  <input
                    id={`qty-${l.id}`}
                    ref={(el) => { if (el) qtyRefs.current.set(l.id, el); else qtyRefs.current.delete(l.id) }}
                    inputMode="numeric" pattern="[0-9]*" autoComplete="off"
                    value={draft[l.id] ?? (active === l.id ? '' : value ?? '')}
                    onFocus={() => setActive(l.id)}
                    onChange={(e) => setDraft((d) => ({ ...d, [l.id]: e.target.value.replace(/[^0-9]/g, '') }))}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveDraft(l.id) } }}
                    placeholder="Count"
                    className="w-28 rounded-lg border border-gray-300 px-3 py-2.5 text-lg font-semibold text-gray-900"
                  />
                  <button type="button" onClick={() => saveDraft(l.id)} disabled={!(draft[l.id] ?? '').trim()} className="rounded-lg bg-gray-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40">Save</button>
                  <button type="button" onClick={() => void save(l.id, 0)} className="rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm font-semibold text-gray-700">0 / not here</button>
                </div>
              )}
            </li>
          )
        })}
        {lines.length === 0 && <li className="rounded-xl border border-gray-200 bg-white p-6 text-center text-sm text-gray-500">{count.lines.length ? 'Everything is counted.' : 'Nothing listed for this location yet: scan what you find.'}</li>}
      </ul>

      {open && (
        <div className="mt-6 flex flex-wrap gap-3 pb-10">
          <button type="button" onClick={() => void finish('submit')} disabled={busy || done === 0} className="flex-1 rounded-lg bg-green-700 px-4 py-3 text-base font-semibold text-white hover:bg-green-800 disabled:opacity-50">
            Submit for review ({done})
          </button>
          <button type="button" onClick={() => void finish('cancel')} disabled={busy} className="rounded-lg border border-gray-300 bg-white px-4 py-3 text-sm font-semibold text-gray-700">Cancel count</button>
        </div>
      )}
    </div>
  )
}
