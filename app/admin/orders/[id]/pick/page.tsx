import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getAdminClient } from '@/lib/supabase'
import PrintButton from '@/components/admin/PrintButton'
import type { OrderItemRecord, OrderRequest } from '@/lib/types'
import { buildPickList } from '@/lib/pick-list'
import { orderMetadata } from '@/lib/admin-order-title'

export const dynamic = 'force-dynamic'

interface PickPageProps {
  params: Promise<{ id: string }>
}

type Db = ReturnType<typeof getAdminClient>

/**
 * Pick bin code per product (migration 0118). `available` is false before
 * 0118 runs: the page then lists by SKU and says why.
 */
async function loadBins(db: Db, productIds: string[]): Promise<{ available: boolean; byProduct: Map<string, string> }> {
  const byProduct = new Map<string, string>()
  if (!productIds.length) return { available: true, byProduct }
  const { data: rows, error } = await db.from('products').select('id, pick_bin_id').in('id', productIds)
  if (error) return { available: false, byProduct }
  const binIds = [...new Set(((rows ?? []) as { pick_bin_id: string | null }[]).map((r) => r.pick_bin_id).filter((x): x is string => !!x))]
  if (!binIds.length) return { available: true, byProduct }
  const { data: bins } = await db.from('bins').select('id, code').in('id', binIds)
  const codeById = new Map(((bins ?? []) as { id: string; code: string }[]).map((b) => [b.id, b.code]))
  for (const r of (rows ?? []) as { id: string; pick_bin_id: string | null }[]) {
    const code = r.pick_bin_id ? codeById.get(r.pick_bin_id) : undefined
    if (code) byProduct.set(r.id, code)
  }
  return { available: true, byProduct }
}

// The warehouse pick list for one order: every line with its pick bin, in
// walking order (lib/pick-list.ts), a tick box per line, quantities in cases /
// packs / pieces. Printed from the admin order page.
export async function generateMetadata({ params }: PickPageProps) {
  return orderMetadata(params, 'Pick')
}

export default async function PickListPage({ params }: PickPageProps) {
  const { id } = await params
  const db = getAdminClient()

  const { data: order } = await db.from('order_requests').select('*').eq('id', id).single<OrderRequest>()
  if (!order) notFound()
  const { data: itemData } = await db.from('order_items').select('*').eq('order_id', id)
  const items = (itemData ?? []) as OrderItemRecord[]
  const bins = await loadBins(db, items.map((it) => it.product_id).filter((x): x is string => !!x))
  const { lines, noBin, pieces } = buildPickList(items, bins.byProduct)
  const who = order.customer_company || order.customer_name
  const shipTo = [order.ship_city, order.ship_state].filter(Boolean).join(', ')

  return (
    <div className="mx-auto max-w-3xl bg-white p-8 text-gray-900 print:max-w-none print:p-0">
      <div className="mb-8 flex items-center justify-between print:hidden">
        <Link href={`/admin/orders/${order.id}`} className="text-sm text-gray-500 hover:text-gray-700">
          ← Back to order
        </Link>
        <PrintButton />
      </div>

      <header className="flex items-start justify-between border-b-2 border-gray-900 pb-4">
        <div>
          <h1 className="text-xl font-bold">Pick list</h1>
          <p className="text-sm text-gray-700">{who}{shipTo ? ` · ships to ${shipTo}` : ''}</p>
        </div>
        <div className="text-right">
          <p className="font-mono text-lg font-bold">{order.reference_code}</p>
          <p className="text-sm text-gray-600">{new Date(order.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</p>
          <p className="text-sm text-gray-600">{lines.length} line{lines.length === 1 ? '' : 's'} · {pieces.toLocaleString()} pcs</p>
        </div>
      </header>

      {!bins.available ? (
        <p className="mt-4 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 print:border print:border-gray-400 print:bg-white">
          Bins aren&apos;t set up yet (migration 0118), so this list is by SKU.
        </p>
      ) : noBin > 0 ? (
        <p className="mt-4 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 print:border print:border-gray-400 print:bg-white">
          {noBin === lines.length ? 'No line has a bin yet' : `${noBin} line${noBin === 1 ? ' has' : 's have'} no bin`}: listed last, by SKU.
          <span className="print:hidden"> Assign bins on <Link href="/admin/bins/assign" className="underline">Assign products to bins</Link>.</span>
        </p>
      ) : null}

      <table className="mt-4 w-full border-collapse text-sm">
        <thead>
          <tr className="border-b-2 border-gray-900 text-left text-xs uppercase tracking-wide">
            <th className="w-8 py-2"><span className="sr-only">Picked</span></th>
            <th className="py-2 pr-3">Bin</th>
            <th className="py-2 pr-3">SKU</th>
            <th className="py-2 pr-3">Item</th>
            <th className="py-2 text-right">Qty</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={`${l.sku}-${i}`} className="break-inside-avoid border-b border-gray-200 align-top">
              <td className="py-2"><span aria-hidden="true" className="inline-block h-4 w-4 border-2 border-gray-700" /></td>
              <td className="whitespace-nowrap py-2 pr-3 font-mono font-bold">{l.bin ?? '—'}</td>
              <td className="whitespace-nowrap py-2 pr-3 font-mono text-xs">{l.sku}</td>
              <td className="py-2 pr-3">
                {l.name}
                {l.short > 0 && <span className="block text-xs font-semibold">Short when ordered: {l.short} pcs over stock</span>}
              </td>
              <td className="whitespace-nowrap py-2 text-right">
                <span className="font-semibold">{l.qtyText}</span>
                {l.qtyText !== `${l.qty} pcs` && l.qtyText !== `${l.qty} pc` && <span className="block text-xs text-gray-600">= {l.qty.toLocaleString()} pcs</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <footer className="mt-10 grid grid-cols-3 gap-6 text-sm">
        <p className="border-t border-gray-700 pt-1">Picked by</p>
        <p className="border-t border-gray-700 pt-1">Date</p>
        <p className="border-t border-gray-700 pt-1">Checked by</p>
      </footer>
    </div>
  )
}
