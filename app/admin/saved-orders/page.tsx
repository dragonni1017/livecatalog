import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import type { SavedOrderSummary } from '@/lib/saved-orders'
import { listSaved, SavedOrdersUnavailableError } from '@/lib/saved-orders-db'
import SavedOrdersTable from './SavedOrdersTable'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Saved orders' }

export const dynamic = 'force-dynamic'

// Every saved order (migration 0102): carts that customers, reps and admins
// saved to finish later. They are not orders: nothing here reaches QuickBooks;
// a saved order only becomes an order when its owner resumes and submits it.
export default async function AdminSavedOrdersPage() {
  let orders: SavedOrderSummary[] | null = null
  let unavailable = false
  try {
    orders = await listSaved(getAdminClient(), null, { limit: 500 })
  } catch (err) {
    if (err instanceof SavedOrdersUnavailableError) unavailable = true
    else console.error('[admin/saved-orders]', err instanceof Error ? err.message : err)
  }
  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <Link href="/admin" className="text-sm text-red-700 underline hover:text-red-800">← Admin</Link>
      <h1 className="mt-1 text-2xl font-bold text-gray-900">Saved orders</h1>
      <p className="mt-1 max-w-3xl text-sm text-gray-600">
        Carts saved to finish later. Not orders and never sent to QuickBooks unless the owner resumes one from{' '}
        <span className="font-mono">/saved-orders</span> and submits it. Kept until deleted.
      </p>
      {unavailable ? (
        <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Saved orders aren&apos;t set up yet: apply migration 0102_saved_orders.sql in the Supabase SQL editor.
        </p>
      ) : !orders ? (
        <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Couldn&apos;t load the list. Please reload.</p>
      ) : (
        <SavedOrdersTable initial={orders} />
      )}
    </div>
  )
}
