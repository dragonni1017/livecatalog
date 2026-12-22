import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { getPriceAudience } from '@/lib/price-access'
import { GuideUnavailableError, loadGuide } from '@/lib/order-guide-db'
import type { GuideItemView } from '@/lib/order-guide'
import OrderGuideEditor from '@/components/catalog/OrderGuideEditor'
import { getDisplaySettings } from '@/lib/display-settings'
import { stockHiddenFromCustomers } from '@/lib/stock-visibility'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'My order guide' }

export const dynamic = 'force-dynamic'

// The signed-in customer's own order guide (migration 0100).
export default async function OrderGuidePage() {
  const user = await getSessionUser()
  if (!user?.email) redirect('/login?from=/account/order-guide')

  const db = getAdminClient()
  let items: GuideItemView[] | null = null
  try {
    const withPrices = (await getPriceAudience(db, { user })) === 'priced'
    items = await loadGuide(db, user.email, { withPrices })
  } catch (err) {
    if (!(err instanceof GuideUnavailableError)) throw err
  }

  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/account" className="-mt-2 mb-4 inline-flex items-center gap-1 py-2 text-sm text-gray-600 hover:text-gray-800">
        ← My account
      </Link>
      <h1 className="mb-1 text-2xl font-bold text-gray-900">My order guide</h1>
      <p className="mb-6 text-sm text-gray-600">
        Your usual items. Change quantities or units, put them in the order you like, then add them all to the cart.
        Prices show in the cart.
      </p>
      {items === null ? (
        <p className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600">Order guides aren&apos;t available yet.</p>
      ) : (
        <OrderGuideEditor initial={items} mode="customer" saveUrl="/api/account/order-guide" showStock={!stockHiddenFromCustomers(await getDisplaySettings())} />
      )}
    </div>
  )
}
