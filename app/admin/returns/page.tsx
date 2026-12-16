import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { loadReturns } from '@/lib/returns-db'
import type { ReturnRequest } from '@/lib/returns'
import ReturnsTable, { type ReturnRow } from './ReturnsTable'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Returns' }

export const dynamic = 'force-dynamic'

// Default view: anything still needing action, plus the last 30 days.
function stillRelevant(r: ReturnRequest, now = Date.now()): boolean {
  if (r.status === 'requested' || (r.status === 'approved' && !r.credit_issued_at)) return true
  return now - Date.parse(r.created_at) < 30 * 86_400_000
}

// Customers' return requests (migration 0091, lib/returns.ts). Waiting ones
// first; ?all=1 also shows decided ones from further back.
export default async function ReturnsPage({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const { all } = await searchParams
  const showAll = all === '1'
  const db = getAdminClient()

  let rows: ReturnRow[] = []
  let loadError = false
  try {
    const returns: ReturnRequest[] = await loadReturns(db, { limit: showAll ? 500 : 100 })
    const orderIds = [...new Set(returns.map((r) => r.order_id))]
    const { data: orders } = orderIds.length
      ? await db.from('order_requests').select('id, reference_code, customer_name, customer_email, customer_company').in('id', orderIds)
      : { data: [] }
    const byId = new Map((orders ?? []).map((o) => [o.id, o]))
    rows = returns
      .filter((r) => showAll || stillRelevant(r))
      .map((r) => ({ ...r, order: byId.get(r.order_id) ?? null }))
      .sort((a, b) => Number(b.status === 'requested') - Number(a.status === 'requested'))
  } catch (err) {
    console.error('[admin/returns]', err instanceof Error ? err.message : err)
    loadError = true
  }
  const waiting = rows.filter((r) => r.status === 'requested').length
  const needCredit = rows.filter((r) => r.status === 'approved' && !r.credit_issued_at).length

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6">
        <Link href="/admin" className="text-sm text-red-600 hover:text-red-700">← Admin</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Returns</h1>
        {(waiting > 0 || needCredit > 0) && (
          <p className="mt-0.5 text-sm font-medium text-amber-700">
            {[waiting > 0 && `${waiting} waiting for a decision`, needCredit > 0 && `${needCredit} approved without a credit yet`].filter(Boolean).join(' · ')}
          </p>
        )}
        <p className="mt-1 text-sm text-gray-500">
          Customers request returns from their order page within 30 days of the order being converted. Approve or
          decline emails the customer. Nothing changes in QuickBooks: issue the credit memo there, then tick
          &ldquo;Credit issued&rdquo;.{' '}
          <Link href={showAll ? '?' : '?all=1'} className="text-red-600 underline hover:text-red-700">
            {showAll ? 'Show recent only' : 'Show all'}
          </Link>
        </p>
      </div>
      {loadError ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Couldn&apos;t load returns. If this is new, run{' '}
          <code className="font-mono">supabase/migrations/0091_return_requests.sql</code> in the Supabase SQL editor.
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-lg border border-gray-200 bg-white px-4 py-6 text-center text-sm text-gray-500">No return requests yet.</p>
      ) : (
        <ReturnsTable initialRows={rows} />
      )}
    </div>
  )
}
