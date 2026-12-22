import Link from 'next/link'
import type { Metadata } from 'next'
import { getAdminClient } from '@/lib/supabase'
import { listOrders, STATUS_LABEL, type PoSummary } from '@/lib/purchase-orders-db'
import { measuredLeadTime } from '@/lib/po-receiving'
import { LEAD_DAYS } from '@/lib/reorder'
import MatchContainersButton from '@/components/admin/MatchContainersButton'

export const metadata: Metadata = { title: 'Purchase orders' }

export const dynamic = 'force-dynamic'

const n = (x: number) => x.toLocaleString('en-US')
const day = (d: string) => new Date(d.length === 10 ? `${d}T00:00:00Z` : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: d.length === 10 ? 'UTC' : undefined })

// Purchase orders (docs/PURCHASE-ORDERS-PLAN.md): drafts, orders on the way,
// and done ones. Start one from the reorder report. In the app only.
export default async function PurchaseOrdersPage() {
  let orders: PoSummary[] | null = null
  let lead: { medianDays: number | null; lines: number } = { medianDays: null, lines: 0 }
  try {
    const db = getAdminClient()
    ;[orders, lead] = await Promise.all([listOrders(db), measuredLeadTime(db).catch((e) => { console.error('[admin/purchase-orders] lead time', e instanceof Error ? e.message : e); return { medianDays: null, lines: 0 } })])
  } catch (err) {
    console.error('[admin/purchase-orders]', err instanceof Error ? err.message : err)
  }
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
  const groups: { title: string; rows: PoSummary[]; empty: string }[] = orders ? [
    { title: 'Drafts', rows: orders.filter((o) => o.status === 'draft'), empty: 'No drafts.' },
    { title: 'On the way', rows: orders.filter((o) => o.status === 'sent' || o.status === 'partly_received'), empty: 'Nothing on order.' },
    { title: 'Done', rows: orders.filter((o) => o.status === 'received' || o.status === 'cancelled'), empty: 'None yet.' },
  ] : []
  const th = 'px-3 py-2 text-left text-xs font-semibold text-gray-600'
  const td = 'px-3 py-2 text-sm text-gray-800'

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-5xl px-4 py-8">
        <Link href="/admin" className="text-sm text-red-600 hover:text-red-700">← Admin</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Purchase orders</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">
          Orders to the supplier. Start one on the <Link href="/admin/reorder" className="underline">Reorder</Link> report (tick products, Create draft
          order). Once marked sent, what&apos;s still to come counts as stock on order. Receiving a container credits it to open orders, oldest
          first. Kept in this app only: QuickBooks and Erply are not changed.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <MatchContainersButton />
          <span className="text-sm text-gray-700">
            Lead time: {lead.medianDays != null
              ? <><span className="font-semibold">{lead.medianDays} days</span> measured (median of {n(lead.lines)} product{lead.lines === 1 ? '' : 's'}, sent to first received)</>
              : 'not measured yet'}{' '}· the reorder report uses {LEAD_DAYS} days
          </span>
        </div>
        {!orders ? (
          <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Couldn&apos;t load orders. Please reload.</p>
        ) : groups.map((g) => (
          <section key={g.title} className="mt-6">
            <h2 className="text-lg font-semibold text-gray-900">{g.title} <span className="text-sm font-normal text-gray-600">({n(g.rows.length)})</span></h2>
            <div className="mt-2 overflow-x-auto rounded-lg border border-gray-200 bg-white">
              <table className="min-w-full">
                <caption className="sr-only">{g.title}</caption>
                <thead className="bg-gray-50">
                  <tr>
                    <th scope="col" className={th}>Order</th>
                    <th scope="col" className={th}>Supplier</th>
                    <th scope="col" className={th}>Status</th>
                    <th scope="col" className={`${th} text-right`}>Products</th>
                    <th scope="col" className={`${th} text-right`}>Pieces</th>
                    <th scope="col" className={`${th} text-right`}>To come</th>
                    <th scope="col" className={th}>Sent</th>
                    <th scope="col" className={th}>Expected</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {g.rows.map((o) => {
                    const late = (o.status === 'sent' || o.status === 'partly_received') && !!o.expected_at && o.expected_at < today
                    return (
                      <tr key={o.id}>
                        <td className={td}><Link href={`/admin/purchase-orders/${o.id}`} className="font-mono font-medium text-gray-900 hover:text-red-700 hover:underline">{o.ref}</Link></td>
                        <td className={td}>{o.supplier || '—'}</td>
                        <td className={`${td} whitespace-nowrap`}>{STATUS_LABEL[o.status]}</td>
                        <td className={`${td} text-right`}>{n(o.lineCount)}</td>
                        <td className={`${td} text-right`}>{n(o.pieces)}</td>
                        <td className={`${td} text-right`}>{o.status === 'draft' || o.status === 'cancelled' ? '—' : n(o.remaining)}</td>
                        <td className={`${td} whitespace-nowrap`}>{o.sent_at ? day(o.sent_at) : '—'}</td>
                        <td className={`${td} whitespace-nowrap ${late ? 'font-semibold text-red-700' : ''}`}>{o.expected_at ? `${day(o.expected_at)}${late ? ' (late)' : ''}` : '—'}</td>
                      </tr>
                    )
                  })}
                  {g.rows.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-sm text-gray-600">{g.empty}</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
