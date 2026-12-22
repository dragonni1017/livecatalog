import Link from 'next/link'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { GuideUnavailableError, loadGuide, normEmail } from '@/lib/order-guide-db'
import { isRepOf } from '@/lib/order-guide-staff'
import type { GuideItemView } from '@/lib/order-guide'
import OrderGuideEditor from '@/components/catalog/OrderGuideEditor'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Order guides' }

export const dynamic = 'force-dynamic'

// A rep's customers (profiles whose sales rep is this rep, migration 0092) and
// their order guides (0100). middleware.ts gates /rep to the rep role; every
// guide shown or saved is re-checked against the profile's sales rep.
export default async function RepOrderGuidesPage({ searchParams }: { searchParams: Promise<{ email?: string }> }) {
  const user = await getSessionUser()
  const me = user?.email?.toLowerCase() ?? ''
  const email = normEmail((await searchParams).email ?? '')
  const db = getAdminClient()
  const { data: customers } = await db.from('customers').select('email, name, company').eq('assigned_rep_email', me).order('company')

  let items: GuideItemView[] | null = null
  let unavailable = false
  let notYours = false
  if (email) {
    try {
      if (await isRepOf(db, email, me)) items = await loadGuide(db, email, { withPrices: true })
      else notYours = true
    } catch (err) {
      if (!(err instanceof GuideUnavailableError)) throw err
      unavailable = true
    }
  }

  return (
    <div className="mx-auto max-w-4xl p-6">
      <Link href="/rep" className="text-sm text-red-600 hover:text-red-700">← Rep account</Link>
      <h1 className="mt-1 text-2xl font-bold text-gray-900">Customer order guides</h1>
      <p className="mb-4 text-sm text-gray-600">Customers whose profile lists you as their sales rep.</p>
      {(customers ?? []).length === 0 ? (
        <p className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600">No customers are assigned to you yet.</p>
      ) : (
        <ul className="mb-6 flex flex-wrap gap-2">
          {(customers ?? []).map((c) => (
            <li key={c.email}>
              <Link
                href={`/rep/order-guides?email=${encodeURIComponent(c.email)}`}
                aria-current={c.email === email ? 'page' : undefined}
                className={`inline-block rounded-md border px-3 py-1.5 text-sm ${c.email === email ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`}
              >
                {c.company || c.name || c.email}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {notYours && <p role="alert" className="text-sm text-red-700">That customer isn&apos;t assigned to you.</p>}
      {unavailable && <p className="text-sm text-gray-600">Order guides aren&apos;t available yet.</p>}
      {items && (
        <>
          <h2 className="mb-2 text-sm font-semibold text-gray-900">{email}</h2>
          <OrderGuideEditor initial={items} mode="staff" saveUrl="/rep/api/order-guide" email={email} />
        </>
      )}
    </div>
  )
}
