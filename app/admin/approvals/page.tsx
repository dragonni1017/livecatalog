import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { loadApprovalQueue } from '@/lib/account-approvals-load'
import ApprovalsTable from './ApprovalsTable'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Account approvals' }

export const dynamic = 'force-dynamic'

// New accounts waiting for approval (lib/account-approvals.ts). With "prices
// only for approved customers" on, these customers see no prices until they
// have a profile with a tier.
export default async function ApprovalsPage() {
  let data: Awaited<ReturnType<typeof loadApprovalQueue>> | null = null
  try {
    data = await loadApprovalQueue(getAdminClient())
  } catch (err) {
    console.error('[admin/approvals]', err instanceof Error ? err.message : err)
  }
  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <Link href="/admin" className="text-sm text-red-700 underline hover:text-red-800">← Admin</Link>
      <h1 className="mt-1 text-2xl font-bold text-gray-900">New accounts waiting for approval</h1>
      <p className="mt-1 max-w-3xl text-sm text-gray-600">
        Website sign-ups with no customer profile yet; until they get a tier they see no prices. Approve gives a tier (and
        optionally a rep) and can email them; &ldquo;Keep at standard pricing&rdquo; just takes them off this list. Later changes:{' '}
        <Link href="/admin/customers" className="underline">Customers</Link>.
      </p>
      {!data ? (
        <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Couldn&apos;t load the list. Please reload.</p>
      ) : data.waiting.length === 0 ? (
        <p className="mt-6 rounded-lg border border-gray-200 bg-white px-4 py-6 text-center text-sm text-gray-600">No accounts are waiting. Everyone who signed up has a profile.</p>
      ) : (
        <ApprovalsTable initial={data.waiting} tiers={data.tiers} reps={data.reps} />
      )}
    </div>
  )
}
