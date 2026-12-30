'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'
import { stripCsSuffix } from '@/lib/pack'

export interface DupGroupView {
  id: string
  dismissed: boolean
  /** Hand-flagged group: why it's here. */
  reason: string | null
  products: {
    id: string
    sku: string
    name: string
    pack: string | null
    barcode: string | null
    stock: number
    priced: boolean
    thumb: string | null
    arrived: string | null
  }[]
}

/** /admin/duplicates: one card per group, Hide per product, "Not duplicates" per group. */
export default function DuplicateGroups({ groups }: { groups: DupGroupView[] }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ key: string; text: string } | null>(null)
  const [hidden, setHidden] = useState<Set<string>>(new Set())

  async function call(key: string, url: string, method: string, body: unknown) {
    setBusy(key)
    setError(null)
    try {
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const err = await readApiError(res, 'Couldn’t save. Please try again.')
      if (err) {
        setError({ key, text: err })
        return false
      }
      return true
    } finally {
      setBusy(null)
    }
  }

  if (groups.length === 0) {
    return <p className="mt-6 rounded-lg border border-gray-200 bg-white px-4 py-6 text-sm text-gray-600">Nothing to look at: no two products on the website share a name.</p>
  }

  return (
    <div className="mt-6 space-y-4">
      {groups.map((g) => {
        const title = stripCsSuffix(g.products[0].name)
        return (
          <section key={g.id} aria-label={title} className={`rounded-xl border bg-white p-4 shadow-sm ${g.dismissed ? 'border-gray-200 opacity-75' : 'border-amber-300'}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h2 className="text-sm font-semibold text-gray-900">
                {title} <span className="font-normal text-gray-500">· {g.products.length} SKUs</span>
              </h2>
              <button
                type="button"
                disabled={busy !== null}
                onClick={async () => {
                  if (await call(g.id, '/admin/api/duplicates', 'POST', { group: g.id, action: g.dismissed ? 'reopen' : 'dismiss' })) router.refresh()
                }}
                className="rounded-md border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                {busy === g.id ? 'Saving…' : g.dismissed ? 'Put back on the list' : 'Not duplicates'}
              </button>
            </div>
            {g.reason && <p className="mt-1 text-sm text-gray-600">{g.reason}</p>}
            {error?.key === g.id && <p role="alert" className="mt-1 text-sm text-red-700">{error.text}</p>}
            <table className="mt-3 w-full table-fixed text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-500">
                  <th scope="col" className="w-14 pb-1"><span className="sr-only">Photo</span></th>
                  <th scope="col" className="pb-1">Product</th>
                  <th scope="col" className="w-32 pb-1">Stock &amp; price</th>
                  <th scope="col" className="w-24 pb-1"><span className="sr-only">Hide</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {g.products.map((p) => {
                  const key = `hide:${p.id}`
                  const isHidden = hidden.has(p.id)
                  return (
                    <tr key={p.id} className="align-top">
                      <td className="py-2">
                        <span className="block h-12 w-12 overflow-hidden rounded bg-gray-100">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {p.thumb && <img src={p.thumb} alt="" className="h-full w-full object-cover" />}
                        </span>
                      </td>
                      <td className="py-2 pr-2">
                        <a href={`/product/${p.id}`} target="_blank" rel="noreferrer" className="font-mono text-red-600 underline hover:text-red-700">{p.sku}</a>
                        <span className="block break-words text-xs text-gray-600">
                          {p.pack ?? 'no pack size'}
                          {p.barcode ? ` · barcode ${p.barcode}` : ' · no barcode'}
                          {p.arrived ? ` · arrived ${p.arrived}` : ''}
                        </span>
                        {error?.key === key && <span role="alert" className="block text-xs text-red-700">{error.text}</span>}
                      </td>
                      <td className="py-2 text-xs text-gray-700">
                        <span className="block">{p.stock > 0 ? `${p.stock.toLocaleString()} in stock` : <span className="text-amber-800">sold out</span>}</span>
                        <span className="block">{p.priced ? 'priced' : <span className="text-amber-800">no price</span>}</span>
                      </td>
                      <td className="py-2 text-right">
                        {isHidden ? (
                          <span className="text-xs text-gray-600">Hidden</span>
                        ) : (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={async () => {
                              const left = g.products.filter((x) => x.id !== p.id && !hidden.has(x.id)).length
                              if (left === 0 && !window.confirm(`Hide ${p.sku} too? Then none of these is on the website.`)) return
                              if (await call(key, '/admin/api/products', 'PATCH', { id: p.id, manually_hidden: true })) {
                                setHidden((s) => new Set(s).add(p.id))
                              }
                            }}
                            className="rounded-md border border-gray-300 px-2.5 py-1 text-xs font-medium text-gray-700 hover:border-red-300 hover:text-red-600 disabled:opacity-50"
                          >
                            {busy === key ? '…' : 'Hide'}
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </section>
        )
      })}
    </div>
  )
}
