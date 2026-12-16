import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { GuideUnavailableError, loadGuide, normEmail } from '@/lib/order-guide-db'
import { hasProfile } from '@/lib/order-guide-staff'
import type { GuideItemView } from '@/lib/order-guide'
import OrderGuideEditor from '@/components/catalog/OrderGuideEditor'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Order guide' }

export const dynamic = 'force-dynamic'

// An admin viewing / editing one customer's order guide (migration 0100).
// Items are added by the customer (product page, past orders); here an admin
// can change quantities and units, reorder or remove them.
export default async function AdminOrderGuidePage({ searchParams }: { searchParams: Promise<{ email?: string }> }) {
  const email = normEmail((await searchParams).email ?? '')
  const db = getAdminClient()
  let items: GuideItemView[] | null = null
  let missing = false
  try {
    if (email && (await hasProfile(db, email))) items = await loadGuide(db, email, { withPrices: true })
    else missing = true
  } catch (err) {
    if (!(err instanceof GuideUnavailableError)) throw err
  }
  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/admin/customers" className="text-sm text-red-600 hover:text-red-700">← Customer profiles</Link>
      <h1 className="mt-1 text-2xl font-bold text-gray-900">Order guide</h1>
      <p className="mb-6 text-sm text-gray-600">{email || 'No customer chosen'}</p>
      {missing ? (
        <p className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600">No customer profile for this email.</p>
      ) : items === null ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          Order guides aren&apos;t set up yet. Run <code className="font-mono">supabase/migrations/0100_order_guides.sql</code> in the Supabase SQL editor.
        </p>
      ) : (
        <OrderGuideEditor initial={items} mode="staff" saveUrl="/admin/api/customers/order-guide" email={email} />
      )}
    </div>
  )
}
