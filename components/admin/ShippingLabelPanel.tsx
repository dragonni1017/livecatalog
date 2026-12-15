'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { formatPriceCents } from '@/lib/order-rules'
import type { ShipAddress, ShippingLabel, ShippingRate } from '@/lib/shippo'
import type { SuggestedParcel } from '@/lib/shipping-parcels'

type Box = { length: string; width: string; height: string; weight: string; note: string; estimated: boolean }

const toBox = (p: SuggestedParcel): Box => ({
  length: String(p.length), width: String(p.width), height: String(p.height), weight: String(p.weight), note: p.note, estimated: p.estimated,
})
const blankBox = (): Box => ({ length: '', width: '', height: '', weight: '', note: '', estimated: false })

/**
 * Admin order page, Converted orders, when Shippo is set up (lib/shippo.ts):
 * the order's boxes (suggested from carton measurements, editable), live
 * rates cheapest first, and buying the label. The package then shows in the
 * Shipping list above with its tracking and label link.
 */
export default function ShippingLabelPanel({ id }: { id: string }) {
  const router = useRouter()
  const [info, setInfo] = useState<{ testMode: boolean; shipTo: ShipAddress | null; missing: string[] } | null>(null)
  const [boxes, setBoxes] = useState<Box[]>([])
  const [rates, setRates] = useState<ShippingRate[] | null>(null)
  const [notes, setNotes] = useState<string[]>([])
  const [picked, setPicked] = useState<string>('')
  const [notify, setNotify] = useState(true)
  const [busy, setBusy] = useState<'rates' | 'buy' | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [bought, setBought] = useState<ShippingLabel | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/admin/api/orders/${id}/shipping`)
      .then((r) => r.json())
      .then((d) => {
        if (cancelled || !d?.configured) return
        setInfo({ testMode: !!d.testMode, shipTo: d.shipTo ?? null, missing: d.missing ?? [] })
        setBoxes((d.parcels as SuggestedParcel[] | undefined)?.length ? (d.parcels as SuggestedParcel[]).map(toBox) : [blankBox()])
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [id])

  if (!info) return null

  const setBox = (i: number, patch: Partial<Box>) => {
    setBoxes((b) => b.map((x, j) => (j === i ? { ...x, ...patch } : x)))
    setRates(null) // boxes changed: old rates no longer apply
  }

  async function quote() {
    setBusy('rates')
    setMsg(null)
    setRates(null)
    setPicked('')
    try {
      const res = await fetch(`/admin/api/orders/${id}/shipping`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parcels: boxes.map((b) => ({ length: Number(b.length), width: Number(b.width), height: Number(b.height), weight: Number(b.weight) })) }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'Could not get rates')
      setRates(d.rates)
      setNotes(d.messages ?? [])
      if (!d.rates.length) setMsg({ ok: false, text: 'No carrier offered a rate for these boxes and this address.' })
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Could not get rates' })
    } finally {
      setBusy(null)
    }
  }

  async function buy() {
    const rate = rates?.find((r) => r.id === picked)
    if (!rate) return
    const what = `${rate.provider} ${rate.service} for ${formatPriceCents(rate.amountCents)}${info?.testMode ? ' (TEST label, not charged)' : ''}`
    if (!window.confirm(`Buy the label: ${what}?`)) return
    setBusy('buy')
    setMsg(null)
    try {
      const res = await fetch(`/admin/api/orders/${id}/shipping/label`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rateId: rate.id, provider: rate.provider, amountCents: rate.amountCents, notify }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'Could not buy the label')
      setBought(d.label)
      setRates(null)
      setMsg({ ok: true, text: `Label bought: ${rate.provider} ${d.label.tracking}.${d.emailed ? ' The customer was emailed.' : ''}` })
      router.refresh()
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Could not buy the label' })
    } finally {
      setBusy(null)
    }
  }

  const input = 'w-16 rounded-md border border-gray-300 px-2 py-1 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500'
  return (
    <div className="mt-4 rounded-lg border border-gray-200 p-3">
      <h4 className="text-sm font-semibold text-gray-800">
        Buy a shipping label
        {info.testMode && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">Test mode: labels are free and not real</span>}
      </h4>
      {!info.shipTo ? (
        <p className="mt-2 text-sm text-red-700">This order has no ship-to address.</p>
      ) : (
        <>
          <p className="mt-1 text-xs text-gray-600">
            To {info.shipTo.company || info.shipTo.name}, {info.shipTo.street1}, {info.shipTo.city}, {info.shipTo.state} {info.shipTo.zip}
          </p>
          {info.missing.length > 0 && (
            <p className="mt-2 text-xs text-amber-800">
              No carton size or case size for {info.missing.join(', ')}: add a box for {info.missing.length === 1 ? 'it' : 'them'} below.
            </p>
          )}
          <table className="mt-2 text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500">
                <th className="pr-2 font-medium">Box</th>
                <th className="pr-2 font-medium">L × W × H (in)</th>
                <th className="pr-2 font-medium">Weight (lb)</th>
                <th className="font-medium"><span className="sr-only">Remove</span></th>
              </tr>
            </thead>
            <tbody>
              {boxes.map((b, i) => (
                <tr key={i}>
                  <td className="pr-2 text-xs text-gray-600">
                    {b.note || `Box ${i + 1}`}
                    {b.estimated && <span className="ml-1 text-amber-700">(estimated)</span>}
                  </td>
                  <td className="whitespace-nowrap pr-2">
                    <input aria-label={`Box ${i + 1} length (in)`} inputMode="decimal" value={b.length} onChange={(e) => setBox(i, { length: e.target.value })} className={input} /> ×{' '}
                    <input aria-label={`Box ${i + 1} width (in)`} inputMode="decimal" value={b.width} onChange={(e) => setBox(i, { width: e.target.value })} className={input} /> ×{' '}
                    <input aria-label={`Box ${i + 1} height (in)`} inputMode="decimal" value={b.height} onChange={(e) => setBox(i, { height: e.target.value })} className={input} />
                  </td>
                  <td className="pr-2">
                    <input aria-label={`Box ${i + 1} weight (lb)`} inputMode="decimal" value={b.weight} onChange={(e) => setBox(i, { weight: e.target.value })} className={input} />
                  </td>
                  <td>
                    <button type="button" onClick={() => { setBoxes((x) => x.filter((_, j) => j !== i)); setRates(null) }} className="text-xs text-gray-500 underline hover:text-red-600" aria-label={`Remove box ${i + 1}`}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => { setBoxes((b) => [...b, blankBox()]); setRates(null) }} className="text-sm text-gray-700 underline hover:text-red-600">
              Add a box
            </button>
            <button type="button" onClick={quote} disabled={busy !== null || boxes.length === 0} className="rounded-md bg-gray-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50">
              {busy === 'rates' ? 'Getting rates…' : 'Get rates'}
            </button>
          </div>

          {rates && rates.length > 0 && (
            <fieldset className="mt-3">
              <legend className="text-xs font-medium text-gray-600">Rates, cheapest first</legend>
              <div className="mt-1 space-y-1">
                {rates.map((r) => (
                  <label key={r.id} className="flex items-center gap-2 text-sm text-gray-800">
                    <input type="radio" name={`rate-${id}`} value={r.id} checked={picked === r.id} onChange={() => setPicked(r.id)} />
                    <span className="w-20 font-semibold">{formatPriceCents(r.amountCents)}</span>
                    <span>{r.provider} {r.service}</span>
                    {r.estimatedDays != null && <span className="text-xs text-gray-500">{r.estimatedDays} day{r.estimatedDays === 1 ? '' : 's'}</span>}
                  </label>
                ))}
              </div>
              {notes.length > 0 && <p className="mt-1 text-xs text-gray-500">{notes.join(' ')}</p>}
              <label className="mt-2 flex items-center gap-2 text-sm text-gray-700">
                <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
                Email the customer the tracking
              </label>
              <button type="button" onClick={buy} disabled={!picked || busy !== null} className="mt-2 rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50">
                {busy === 'buy' ? 'Buying…' : 'Buy label'}
              </button>
            </fieldset>
          )}
        </>
      )}
      {msg && <p role="status" className={`mt-2 text-sm ${msg.ok ? 'text-green-700' : 'text-red-700'}`}>{msg.text}</p>}
      {bought && (
        <p className="mt-1 text-sm">
          <a href={bought.labelUrl} target="_blank" rel="noreferrer" className="font-medium text-red-600 underline hover:text-red-700">Print the label (PDF, 4×6)</a>
        </p>
      )}
    </div>
  )
}
