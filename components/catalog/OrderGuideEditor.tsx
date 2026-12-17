'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { useCart } from '@/lib/cart-context'
import { resolveCdnImage } from '@/lib/image'
import { piecesPer, unitSizes, unitsOffered, type OrderUnit } from '@/lib/order-units'
import { cartLinesFromGuide, type GuideItemView } from '@/lib/order-guide'
import StockBadge from '@/components/catalog/StockBadge'

const UNIT_WORD: Record<OrderUnit, [string, string]> = { pc: ['piece', 'pieces'], pack: ['pack', 'packs'], case: ['case', 'cases'] }

interface Props {
  initial: GuideItemView[]
  /** customer: own guide, with cart buttons; staff: admin/rep editing someone's. */
  mode: 'customer' | 'staff'
  /** False while stock is hidden from customers (customer mode only). */
  showStock?: boolean
  /** PUT endpoint for Save. */
  saveUrl: string
  /** Staff only: whose guide (sent with Save). */
  email?: string
}

// The order guide editor (migration 0100, lib/order-guide.ts). qty is kept in
// pieces; the stepper counts the chosen unit, sizes from the product's name.
// No prices here: a tier customer's price isn't the stored retail price, and
// the cart already shows each viewer's real price (and respects the price gate).
export default function OrderGuideEditor({ initial, mode, saveUrl, email, showStock = true }: Props) {
  const router = useRouter()
  const { addItem } = useCart()
  const [items, setItems] = useState(initial)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const update = (i: number, patch: Partial<GuideItemView>) => {
    setItems((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)))
    setDirty(true); setMsg(null)
  }
  const move = (i: number, d: -1 | 1) => {
    setItems((xs) => {
      const j = i + d
      if (j < 0 || j >= xs.length) return xs
      const next = [...xs]; [next[i], next[j]] = [next[j], next[i]]
      return next
    })
    setDirty(true); setMsg(null)
  }
  const remove = (i: number) => { setItems((xs) => xs.filter((_, j) => j !== i)); setDirty(true); setMsg(null) }

  async function save() {
    setBusy(true); setMsg(null)
    try {
      const res = await fetch(saveUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(email ? { email } : {}), items: items.map((x) => ({ product_id: x.product_id, qty: x.qty, unit: x.unit, note: x.note })) }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not save.')
      setDirty(false); setMsg({ kind: 'ok', text: 'Saved.' })
      router.refresh()
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof Error ? err.message : 'Could not save.' })
    } finally {
      setBusy(false)
    }
  }

  function addLines(lines: ReturnType<typeof cartLinesFromGuide>) {
    for (const { qty, ...item } of lines) addItem(item, qty)
  }
  const addAll = () => { addLines(cartLinesFromGuide(items)); router.push('/cart') }

  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-gray-200 bg-white p-6 text-sm text-gray-600">
        {mode === 'customer'
          ? <>Your order guide is empty. Use <span className="font-medium">Save to my order guide</span> on a product page or on a past order, and your usual items collect here.</>
          : 'This customer has no order guide items yet.'}
      </div>
    )
  }

  const skipped = items.filter((x) => !x.available).length
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {mode === 'customer' && (
          <button type="button" onClick={addAll} className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700">
            Add all to cart
          </button>
        )}
        <button
          type="button"
          onClick={save}
          disabled={!dirty || busy}
          className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          {busy ? 'Saving…' : 'Save changes'}
        </button>
        {dirty && <span className="text-xs text-amber-700">Unsaved changes</span>}
        {msg && <span role={msg.kind === 'error' ? 'alert' : 'status'} className={msg.kind === 'error' ? 'text-sm text-red-700' : 'text-sm text-green-700'}>{msg.text}</span>}
        {mode === 'customer' && skipped > 0 && <span className="text-xs text-gray-500">{skipped} item{skipped === 1 ? '' : 's'} no longer available will be skipped.</span>}
      </div>

      <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
        {items.map((x, i) => {
          const p = x.product
          const sizes = unitSizes(p?.name)
          const offered = unitsOffered(sizes)
          const per = piecesPer(x.unit, sizes)
          const count = Math.max(1, Math.round(x.qty / per))
          const label = p?.name ?? 'Deleted product'
          const img = p?.image_url ? resolveCdnImage(p.image_url, 120) ?? p.image_url : null
          return (
            <li key={x.product_id} className={`flex flex-wrap items-center gap-3 p-3 ${x.available ? '' : 'bg-gray-50'}`}>
              <div className="h-14 w-14 shrink-0 overflow-hidden rounded bg-gray-100">
                {img && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={img} alt="" className="h-full w-full object-contain" loading="lazy" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                {p && x.available ? (
                  <Link href={`/product/${p.id}`} className="text-sm font-medium text-gray-900 hover:text-red-600">{label}</Link>
                ) : (
                  <span className="text-sm font-medium text-gray-700">{label}</span>
                )}
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-gray-600">
                  {p && <span className="font-mono">{p.sku}</span>}
                  {x.available ? p && (mode === 'staff' || showStock) && <StockBadge qty={p.stock_qty ?? 0} /> : <span className="font-medium text-gray-700">No longer available</span>}
                </div>
              </div>

              {x.available && (
                <div className="flex items-center gap-2">
                  {offered.length > 1 && (
                    <select
                      aria-label={`Unit for ${label}`}
                      value={x.unit}
                      onChange={(e) => {
                        const u = e.target.value as OrderUnit
                        const size = piecesPer(u, sizes)
                        update(i, { unit: u, unit_size: u === 'pc' ? null : size, qty: count * size })
                      }}
                      className="rounded-md border border-gray-300 bg-white px-2 py-1 text-sm"
                    >
                      {offered.map((u) => <option key={u} value={u}>{UNIT_WORD[u][1]}</option>)}
                    </select>
                  )}
                  <input
                    type="number"
                    min={1}
                    step={1}
                    inputMode="numeric"
                    value={count}
                    aria-label={`Quantity of ${label}, in ${UNIT_WORD[x.unit][1]}`}
                    onChange={(e) => {
                      const n = Math.max(1, Math.floor(Number(e.target.value) || 1))
                      update(i, { qty: n * per })
                    }}
                    className="w-20 rounded-md border border-gray-300 px-2 py-1 text-right text-sm"
                  />
                  {x.unit !== 'pc' && <span className="text-xs text-gray-600">= {x.qty} pcs</span>}
                </div>
              )}

              <div className="flex items-center gap-1">
                <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${label} up`} className="rounded border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-40">↑</button>
                <button type="button" onClick={() => move(i, 1)} disabled={i === items.length - 1} aria-label={`Move ${label} down`} className="rounded border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-40">↓</button>
                {mode === 'customer' && x.available && (
                  <button type="button" onClick={() => addLines(cartLinesFromGuide([x]))} aria-label={`Add ${label} to cart`} className="rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50">Add</button>
                )}
                <button type="button" onClick={() => remove(i)} aria-label={`Remove ${label} from the order guide`} className="rounded border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:border-red-300 hover:text-red-600">Remove</button>
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
