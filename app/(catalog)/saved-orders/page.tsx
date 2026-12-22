import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { roleOf, type SavedOrderSummary } from '@/lib/saved-orders'
import { listSaved, SavedOrdersUnavailableError } from '@/lib/saved-orders-db'
import SavedOrdersList from '@/components/catalog/SavedOrdersList'
import { loadShareStates } from '@/lib/quotes'
import type { ShareState } from '@/lib/quotes-shared'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Saved orders' }

export const dynamic = 'force-dynamic'

// The signed-in user's own saved orders (migration 0102): customers, reps and
// admins each see only theirs here (admins see everyone's on /admin/saved-orders).
export default async function SavedOrdersPage() {
  const user = await getSessionUser()
  if (!user?.email) redirect('/login?from=/saved-orders')

  let orders: SavedOrderSummary[] | null = null
  try {
    orders = await listSaved(getAdminClient(), user.id)
  } catch (err) {
    if (!(err instanceof SavedOrdersUnavailableError)) throw err
  }
  const role = roleOf(user)
  // Quote links and the customer's answers (migration 0117), reps and admins only.
  let shares: Record<string, ShareState> = {}
  if (orders && role !== 'customer') shares = Object.fromEntries(await loadShareStates(getAdminClient(), orders.map((o) => o.id)))

  return (
    <div className="mx-auto max-w-4xl">
      <Link
        href={role === 'rep' ? '/rep' : '/account'}
        className="-mt-2 mb-4 inline-flex items-center gap-1 py-2 text-sm text-gray-600 hover:text-gray-800"
      >
        ← {role === 'rep' ? 'Rep home' : 'My account'}
      </Link>
      <h1 className="text-2xl font-bold text-gray-900">Saved orders</h1>
      <p className="mt-1 text-sm text-gray-600">
        Orders you started and saved from the cart to finish later. Resume one to put it back in the cart with
        everything you typed; it stays here until you place it or delete it.
      </p>
      {orders === null ? (
        <p className="mt-6 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Saved orders aren&apos;t available yet. Your cart&apos;s &quot;Save as draft&quot; still keeps drafts in this browser.
        </p>
      ) : (
        <SavedOrdersList initial={orders} role={role} shares={shares} />
      )}
    </div>
  )
}
