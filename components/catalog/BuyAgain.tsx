'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCart } from '@/lib/cart-context'
import { stripCsSuffix } from '@/lib/pack'
import { cartLinesFromUsual } from '@/lib/usual-cart-lines'
import type { BuyAgainItem } from '@/lib/buy-again'

function monthYear(d: string): string {
  return new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/** /my-orders: the buyer's regular items (lib/buy-again.ts), to add back to the cart. */
export default function BuyAgain({ items, showStock = true }: { items: BuyAgainItem[]; showStock?: boolean }) {
  const { addItem } = useCart()
  const router = useRouter()
  const [picked, setPicked] = useState<Set<string>>(() => new Set(items.map((i) => i.product.id)))
  const [added, setAdded] = useState<Set<string>>(new Set())

  const add = (rows: BuyAgainItem[]) => {
    for (const { qty, ...line } of cartLinesFromUsual(rows)) addItem(line, qty)
  }
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const allPicked = picked.size === items.length
  const chosen = items.filter((i) => picked.has(i.product.id))

  return (
    <section aria-labelledby="buy-again-h" className="mb-8">
      <h2 id="buy-again-h" className="text-lg font-semibold text-gray-900">Buy again</h2>
      <p className="mt-1 text-sm text-gray-600">
        Items you order most often. Each adds one pack (or piece) at today&apos;s price; change the quantity in your cart.
      </p>
      <div className="mt-3 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr className="border-b border-gray-100 bg-gray-50 text-left text-xs font-medium uppercase tracking-wide text-gray-500">
              <th scope="col" className="w-10 px-3 py-3">
                <input
                  type="checkbox"
                  checked={allPicked}
                  onChange={() => setPicked(allPicked ? new Set() : new Set(items.map((i) => i.product.id)))}
                  aria-label={allPicked ? 'Untick all' : 'Tick all'}
                  className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
                />
              </th>
              <th scope="col" className="px-3 py-3">Product</th>
              <th scope="col" className="w-24 px-3 py-3"><span className="sr-only">Add</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {items.map((i) => {
              const name = stripCsSuffix(i.product.name)
              const done = added.has(i.product.id)
              return (
                <tr key={i.product.id}>
                  <td className="px-3 py-3 align-top">
                    <input
                      type="checkbox"
                      checked={picked.has(i.product.id)}
                      onChange={() => toggle(i.product.id)}
                      aria-label={`Include ${name}`}
                      className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
                    />
                  </td>
                  <td className="px-3 py-3">
                    <Link href={`/product/${i.product.id}`} className="break-words text-gray-900 underline decoration-gray-400 underline-offset-2 hover:text-red-700">
                      {name}
                    </Link>
                    <span className="block text-xs text-gray-600">
                      <span className="font-mono">{i.product.sku}</span> · ordered {i.times} time{i.times === 1 ? '' : 's'}, last {monthYear(i.lastDate)}
                      {showStock && i.product.stock_qty <= 0 && <span className="text-amber-800"> · out of stock</span>}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-right align-top">
                    <button
                      type="button"
                      onClick={() => {
                        add([i])
                        setAdded((s) => new Set(s).add(i.product.id))
                      }}
                      className="rounded-md border border-gray-300 px-2.5 py-1 text-xs font-medium text-gray-700 hover:border-red-300 hover:text-red-600"
                    >
                      {done ? 'Added' : 'Add'}
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={chosen.length === 0}
          onClick={() => {
            add(chosen)
            router.push('/cart')
          }}
          className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
        >
          {chosen.length ? `Add ${chosen.length} item${chosen.length === 1 ? '' : 's'} to cart` : 'Tick items to add'}
        </button>
        {added.size > 0 && (
          <Link href="/cart" className="text-sm text-red-600 underline hover:text-red-700">View cart</Link>
        )}
      </div>
    </section>
  )
}
