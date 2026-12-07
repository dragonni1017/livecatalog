import Link from 'next/link'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { filterCustomers, loadCustomerReps, REP_SOURCE_LABEL, type CustomerWithRep } from '@/lib/customer-reps'

export const dynamic = 'force-dynamic'

// A rep's own QuickBooks customers (lib/customer-reps.ts effective rep:
// website assignment > QuickBooks Rep field > website profile). middleware.ts
// gates /rep/* to the rep role; only customers whose rep is this rep are listed.
export default async function RepCustomersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await getSessionUser()
  const me = (user?.email ?? '').trim().toLowerCase()
  const q = (await searchParams).q ?? ''
  let mine: CustomerWithRep[] = []
  let failed = false
  if (me) {
    try {
      const data = await loadCustomerReps(getAdminClient())
      mine = filterCustomers(data.customers, { rep: me, q })
    } catch (err) {
      console.error('[rep/customers]', err instanceof Error ? err.message : err)
      failed = true
    }
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-4xl px-4 py-10">
        <Link href="/rep" className="text-sm text-red-600 hover:text-red-700">← Rep account</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">My customers</h1>
        <p className="mt-1 text-sm text-gray-600">QuickBooks customers whose sales rep is you. Open one for contact details and order history.</p>

        <form method="get" className="mt-5 flex items-end gap-2 text-sm" aria-label="Search my customers">
          <div>
            <label htmlFor="rc-q" className="mb-1 block text-xs font-medium text-gray-700">Search</label>
            <input id="rc-q" name="q" defaultValue={q} placeholder="Name, email or phone" className="w-64 rounded-md border border-gray-300 bg-white px-3 py-1.5" />
          </div>
          <button type="submit" className="rounded-md bg-gray-900 px-4 py-1.5 font-semibold text-white hover:bg-gray-700">Search</button>
        </form>

        {failed ? (
          <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">Couldn&apos;t load your customers. Please reload.</p>
        ) : mine.length === 0 ? (
          <p className="mt-4 rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600">
            {q ? 'No customers of yours match.' : 'No customers are assigned to you yet. Ask an admin to set you as the rep for your customers.'}
          </p>
        ) : (
          <>
            <p className="mt-4 text-sm text-gray-600">{mine.length.toLocaleString()} customer{mine.length === 1 ? '' : 's'}</p>
            <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
              {mine.map((c) => (
                <li key={c.listId}>
                  <Link href={`/rep/customers/${encodeURIComponent(c.listId)}`} className="block px-4 py-3 hover:bg-gray-50">
                    <span className="font-medium text-gray-900">{c.companyName || c.fullName}</span>
                    <span className="block text-xs text-gray-600">
                      {[c.email, c.phone].filter(Boolean).join(' · ') || 'No contact details'}
                      {c.source && ` · ${REP_SOURCE_LABEL[c.source]}`}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  )
}
