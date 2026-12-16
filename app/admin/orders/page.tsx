import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import OrdersTable, { type OrderRow } from '@/components/admin/OrdersTable'
import { waitingIds } from '@/lib/manager-approval'
import { shippedIds } from '@/lib/shipments'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Orders' }

export const dynamic = 'force-dynamic'

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string; view?: string }>
}) {
  const { email, view } = await searchParams
  // One "now" for the whole render, so server and client agree on ages.
  const nowIso = new Date().toISOString()
  const db = getAdminClient()
  const { data } = await db
    .from('order_requests')
    .select('id, reference_code, status, customer_name, customer_company, customer_email, subtotal_cents, created_at, entered_in_qb, notes, applied_tier_code, dismissed_at, dismissed_reason, assigned_rep_email, order_items(count)')
    .order('created_at', { ascending: false })

  const orders = (data ?? []) as OrderRow[]
  // Rep custom prices waiting for approval (migration 0112): its own query so
  // the list above never depends on the 0112 columns.
  const managerIds = await waitingIds(db)
  // Shipped orders (migration 0116), same reason; null before it.
  const shipped = await shippedIds(db)
  // Dismissed test/duplicate/spam requests (migration 0069) aren't waiting on anyone.
  const openCount = orders.filter((o) => o.status === 'new' && !o.dismissed_at).length
  const dismissedCount = orders.filter((o) => o.dismissed_at).length

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-7xl mx-auto px-4 py-10">
        {/* Header */}
        <div className="mb-6">
          <Link href="/admin" className="text-sm text-gray-500 hover:text-gray-700 transition-colors">
            ← Back to Dashboard
          </Link>
          <div className="mt-2 flex items-center justify-between gap-4">
            <h1 className="text-2xl font-bold text-gray-900">Order Requests</h1>
            <a
              href="/admin/api/orders/export"
              className="shrink-0 rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
            >
              Export CSV
            </a>
          </div>
        </div>

        {/* Counts */}
        <div className="mb-6 flex flex-wrap gap-4 text-sm">
          <span className="rounded-lg bg-white border border-gray-200 px-4 py-2 text-gray-700">
            <span className="font-semibold text-gray-900">{orders.length.toLocaleString()}</span> total
          </span>
          <span className="rounded-lg bg-white border border-gray-200 px-4 py-2 text-gray-700">
            <span className="font-semibold text-gray-900">{openCount.toLocaleString()}</span> new
          </span>
          {dismissedCount > 0 && (
            <span className="rounded-lg bg-white border border-gray-200 px-4 py-2 text-gray-500">
              <span className="font-semibold text-gray-700">{dismissedCount.toLocaleString()}</span> dismissed (hidden)
            </span>
          )}
        </div>

        {/* Table with filters/search */}
        <OrdersTable orders={orders} initialSearch={email} initialFollowUp={view === 'followup'} nowIso={nowIso} managerIds={managerIds} initialManagerOnly={view === 'manager'} shippedIds={shipped} initialShip={view === 'toship' ? 'toship' : 'all'} />
      </div>
    </div>
  )
}
