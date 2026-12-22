import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getAdminClient } from '@/lib/supabase'
import { loadOrder } from '@/lib/purchase-orders-db'
import { receiptsFor } from '@/lib/po-receiving'
import PurchaseOrderEditor from '@/components/admin/PurchaseOrderEditor'

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const found = /^[0-9a-f-]{36}$/i.test(id) ? await loadOrder(getAdminClient(), id).catch(() => null) : null
  return { title: found ? found.order.ref : 'Purchase order' }
}

// One purchase order (components/admin/PurchaseOrderEditor.tsx).
export default async function PurchaseOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  const db = getAdminClient()
  const found = await loadOrder(db, id)
  if (!found) notFound()
  // Receipts are extra detail: the order still opens if they can't be read.
  const receipts = Object.fromEntries(await receiptsFor(db, found.lines.map((l) => l.id)).catch((e) => { console.error('[admin/purchase-orders/id] receipts', e instanceof Error ? e.message : e); return new Map() }))
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-5xl px-4 py-8">
        <Link href="/admin/purchase-orders" className="text-sm text-red-600 hover:text-red-700">← Purchase orders</Link>
        <PurchaseOrderEditor key={`${found.order.status}:${found.lines.map((l) => l.id).join()}`} order={found.order} lines={found.lines} receipts={receipts} />
      </div>
    </div>
  )
}
