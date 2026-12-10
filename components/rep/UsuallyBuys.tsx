'use client'

import { useState } from 'react'
import Link from 'next/link'
import StartOrderForCustomer from '@/components/rep/StartOrderForCustomer'
import { defaultUnit, piecesPer, unitSizes } from '@/lib/order-units'
import { stripCsSuffix } from '@/lib/pack'
import type { StartForPayload } from '@/lib/saved-orders'
import type { CartItem } from '@/lib/types'
import type { UsuallyBuys as UsuallyBuysData } from '@/lib/usually-buys'
import type { DueItem } from '@/lib/due-to-reorder'

type Row = UsuallyBuysData['items'][number]

/**
 * Cart lines for the ticked items: one of each product's default unit (pack
 * when it has one), priced 0 until the cart reprices them for the rep's
 * session, like a resumed saved order.
 */
export function cartLinesFromUsual(rows: { product: Pick<Row['product'], 'id' | 'sku' | 'name' | 'image_url'> }[]): CartItem[] {
  return rows.map(({ product: p }) => {
    const sizes = unitSizes(p.name)
    const unit = defaultUnit(sizes)
    return {
      productId: p.id,
      sku: p.sku,
      name: stripCsSuffix(p.name),
      priceCents: 0,
      imageUrl: p.image_url,
      qty: piecesPer(unit, sizes),
      ...(unit !== 'pc' ? { unit, unitSize: piecesPer(unit, sizes) } : {}),
    }
  })
}

function shortDate(d: string): string {
  return new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

/** /rep/customers/[listId]: the customer's regular items, from QuickBooks invoice lines. */
export default function UsuallyBuys({
  data,
  due = [],
  customerLabel,
  start,
  tierCode,
}: {
  data: UsuallyBuysData
  /** Regular items they're late on (lib/due-to-reorder.ts), most overdue first. */
  due?: DueItem[]
  customerLabel: string
  start: StartForPayload
  tierCode: string | null
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(data.items.map((i) => i.product.id)))
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const allPicked = picked.size === data.items.length
  const chosen = data.items.filter((i) => picked.has(i.product.id))
  const dueById = new Map(due.map((d) => [d.productId, d]))

  return (
    <section aria-labelledby="usually-buys-h" className="mt-8">
      <h2 id="usually-buys-h" className="text-lg font-semibold text-gray-900">Usually buys</h2>
      <p className="mt-1 text-sm text-gray-600">
        From {data.invoiceCount.toLocaleString()} QuickBooks invoice{data.invoiceCount === 1 ? '' : 's'} in the last 12 months, most often first.
        Quantities are as invoiced; the order starts at one pack (or piece) of each for you to adjust.
        {data.notInCatalog > 0 && ` ${data.notInCatalog} other item${data.notInCatalog === 1 ? ' isn’t' : 's aren’t'} on the website and ${data.notInCatalog === 1 ? 'is' : 'are'} left out.`}
      </p>
      {due.length > 0 && (
        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-4">
          <h3 className="text-sm font-semibold text-amber-900">Due to reorder: {due.length} item{due.length === 1 ? '' : 's'}</h3>
          <p className="mt-1 text-sm text-amber-900">
            They usually reorder {due.length === 1 ? 'this' : 'these'} on a rhythm and are now late:{' '}
            {due.slice(0, 5).map((d) => stripCsSuffix(d.name)).join(', ')}{due.length > 5 ? '…' : ''}.
          </p>
          <StartOrderForCustomer
            customerLabel={customerLabel}
            start={start}
            tierCode={tierCode}
            items={cartLinesFromUsual(due.map((d) => ({ product: { id: d.productId, sku: d.sku, name: d.name, image_url: d.imageUrl } })))}
            buttonLabel={`Start an order with the ${due.length} due item${due.length === 1 ? '' : 's'}`}
          />
        </div>
      )}
      {data.items.length === 0 ? (
        <p className="mt-3 rounded-lg border border-gray-200 bg-white px-4 py-4 text-sm text-gray-600">
          {data.invoiceCount > 0 ? 'None of their invoiced items are on the website.' : 'No QuickBooks invoices for this customer in the last 12 months.'}
        </p>
      ) : (
        <>
          <div className="mt-3 overflow-x-auto rounded-lg border border-gray-200 bg-white">
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-600">
                <tr>
                  <th scope="col" className="w-10 px-3 py-2">
                    <input
                      type="checkbox"
                      checked={allPicked}
                      onChange={() => setPicked(allPicked ? new Set() : new Set(data.items.map((i) => i.product.id)))}
                      aria-label={allPicked ? 'Untick all' : 'Tick all'}
                      className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
                    />
                  </th>
                  <th scope="col" className="px-3 py-2">Product</th>
                  <th scope="col" className="px-3 py-2 text-right">Invoices</th>
                  <th scope="col" className="px-3 py-2">Last ordered</th>
                  <th scope="col" className="px-3 py-2 text-right">Last qty</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {data.items.map((i) => {
                  const name = stripCsSuffix(i.product.name)
                  return (
                    <tr key={i.product.id}>
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={picked.has(i.product.id)}
                          onChange={() => toggle(i.product.id)}
                          aria-label={`Include ${name}`}
                          className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <Link href={`/product/${i.product.id}`} className="text-gray-900 underline decoration-gray-400 underline-offset-2 hover:text-red-700">{name}</Link>
                        <span className="ml-2 font-mono text-xs text-gray-500">{i.product.sku}</span>
                        {dueById.has(i.product.id) && (
                          <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                            Due: usually every {dueById.get(i.product.id)!.gapDays} days, last {dueById.get(i.product.id)!.daysSince} days ago
                          </span>
                        )}
                        {i.product.stock_qty <= 0 && <span className="ml-2 text-xs text-amber-800">out of stock</span>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right text-gray-800">{i.invoices} of {data.invoiceCount}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-gray-700">{shortDate(i.lastDate)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right text-gray-700">{i.lastQty === null ? '—' : i.lastQty.toLocaleString()}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <StartOrderForCustomer
            customerLabel={customerLabel}
            start={start}
            tierCode={tierCode}
            items={cartLinesFromUsual(chosen)}
            buttonLabel={chosen.length ? `Start an order with ${chosen.length} item${chosen.length === 1 ? '' : 's'}` : 'Tick items to start an order'}
          />
        </>
      )}
    </section>
  )
}
