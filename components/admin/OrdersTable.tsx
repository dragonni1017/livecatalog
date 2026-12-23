'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import OrderStatusBadge from '@/components/admin/OrderStatusBadge'
import EnteredInQbToggle from '@/components/admin/EnteredInQbToggle'
import { tierLabel } from '@/lib/order-rules'
import { DISMISS_REASON_LABELS, isDismissReason } from '@/lib/order-dismiss'
import { isWaiting, waitAge } from '@/lib/order-age'
import { cleanupHints, describeHint } from '@/lib/order-cleanup'
import QuietCloseControls from '@/components/admin/QuietCloseControls'
import BulkCloseOld from '@/components/admin/BulkCloseOld'
import type { OrderStatus } from '@/lib/types'

export interface OrderRow {
  id: string
  reference_code: string
  status: OrderStatus
  customer_name: string
  customer_company: string | null
  customer_email: string | null
  subtotal_cents: number
  created_at: string
  entered_in_qb: boolean
  notes: string | null
  applied_tier_code: string | null
  dismissed_at: string | null
  dismissed_reason: string | null
  assigned_rep_email: string | null
  order_items: { count: number }[]
}

function formatPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

const STATUS_FILTERS: { value: OrderStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All statuses' },
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'converted', label: 'Converted' },
  { value: 'lost', label: 'Lost' },
]

const WAIT_STYLES = {
  fresh: 'bg-gray-100 text-gray-600',
  amber: 'bg-amber-100 text-amber-800',
  red: 'bg-red-100 text-red-700',
} as const

function WaitBadge({ createdAt, nowIso }: { createdAt: string; nowIso: string }) {
  const a = waitAge(createdAt, nowIso)
  const text = a.calendarDays === 0 ? 'Waiting: today' : `Waiting ${a.calendarDays}d`
  return (
    <span
      className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${WAIT_STYLES[a.level]}`}
      title={`${a.businessDays} business day${a.businessDays === 1 ? '' : 's'} without a response`}
    >
      {text}
    </span>
  )
}

export default function OrdersTable({
  orders,
  initialSearch,
  initialFollowUp = false,
  nowIso,
  managerIds = [],
  initialManagerOnly = false,
  shippedIds = null,
  initialShip = 'all',
}: {
  orders: OrderRow[]
  initialSearch?: string
  /** Start on "Needs follow-up" (/admin/orders?view=followup, the dashboard link). */
  initialFollowUp?: boolean
  nowIso: string
  /** Orders whose rep custom prices wait for approval (migration 0112). */
  managerIds?: string[]
  /** Start on just those (/admin/orders?view=manager, the dashboard link). */
  initialManagerOnly?: boolean
  /** Shipped orders (migration 0116); null before it, which hides the shipping filter. */
  shippedIds?: string[] | null
  /** /admin/orders?view=toship: converted, not shipped yet. */
  initialShip?: 'all' | 'toship' | 'shipped'
}) {
  // Needs follow-up: waiting orders only (new, not dismissed), oldest first.
  const [followUp, setFollowUp] = useState(initialFollowUp)
  const held = useMemo(() => new Set(managerIds), [managerIds])
  const [managerOnly, setManagerOnly] = useState(initialManagerOnly && managerIds.length > 0)
  const waitingCount = useMemo(() => orders.filter(isWaiting).length, [orders])
  // Later quote from the same customer etc., for closing old ones (lib/order-cleanup.ts).
  const hints = useMemo(() => cleanupHints(orders), [orders])
  const [status, setStatus] = useState<OrderStatus | 'all'>('all')
  const [qb, setQb] = useState<'all' | 'entered' | 'pending'>('all')
  const shipped = useMemo(() => new Set(shippedIds ?? []), [shippedIds])
  const [ship, setShip] = useState<'all' | 'toship' | 'shipped'>(shippedIds ? initialShip : 'all')
  const [search, setSearch] = useState(initialSearch ?? '')
  // Dismissed test/duplicate/spam requests are hidden unless asked for.
  const [showDismissed, setShowDismissed] = useState(false)
  const dismissedCount = useMemo(() => orders.filter((o) => o.dismissed_at).length, [orders])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    const rows = orders.filter((o) => {
      if (followUp && !isWaiting(o)) return false
      if (managerOnly && !held.has(o.id)) return false
      if (!showDismissed && o.dismissed_at) return false
      if (status !== 'all' && o.status !== status) return false
      if (qb === 'entered' && !o.entered_in_qb) return false
      if (qb === 'pending' && o.entered_in_qb) return false
      if (ship === 'toship' && (o.status !== 'converted' || shipped.has(o.id))) return false
      if (ship === 'shipped' && !shipped.has(o.id)) return false
      if (q) {
        const hay = `${o.reference_code} ${o.customer_name} ${o.customer_company ?? ''} ${o.customer_email ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    return followUp ? [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at)) : rows
  }, [orders, status, qb, ship, shipped, search, showDismissed, followUp, managerOnly, held])

  const selectCls =
    'rounded-md border border-gray-300 bg-white py-1.5 pl-2 pr-7 text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500'

  return (
    <div>
      {/* Filters */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => setFollowUp((v) => !v)}
          className={
            'rounded-md px-3 py-1.5 text-sm font-semibold transition-colors ' +
            (followUp ? 'bg-red-600 text-white hover:bg-red-700' : 'border border-gray-300 bg-white text-gray-700 hover:bg-gray-50')
          }
        >
          Needs follow-up ({waitingCount})
        </button>
        {held.size > 0 && (
          <button
            type="button"
            onClick={() => setManagerOnly((v) => !v)}
            aria-pressed={managerOnly}
            className={
              'rounded-md px-3 py-1.5 text-sm font-semibold transition-colors ' +
              (managerOnly ? 'bg-amber-700 text-white hover:bg-amber-800' : 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100')
            }
          >
            Custom prices to approve ({held.size})
          </button>
        )}
        <input
          type="search"
          aria-label="Search orders by reference or customer" value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search reference or customer…"
          className="w-full max-w-xs rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-900 placeholder-gray-400 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
        />
        <select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value as OrderStatus | 'all')} className={selectCls}>
          {STATUS_FILTERS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <select aria-label="Filter by QuickBooks" value={qb} onChange={(e) => setQb(e.target.value as 'all' | 'entered' | 'pending')} className={selectCls}>
          <option value="all">QB: all</option>
          <option value="pending">QB: not entered</option>
          <option value="entered">QB: entered</option>
        </select>
        {shippedIds && (
          <select aria-label="Filter by shipping" value={ship} onChange={(e) => setShip(e.target.value as 'all' | 'toship' | 'shipped')} className={selectCls}>
            <option value="all">Shipping: all</option>
            <option value="toship">Converted, not shipped</option>
            <option value="shipped">Shipped</option>
          </select>
        )}
        {dismissedCount > 0 && (
          <label className="flex items-center gap-1.5 text-sm text-gray-600">
            <input
              type="checkbox"
              checked={showDismissed}
              onChange={(e) => setShowDismissed(e.target.checked)}
              className="rounded border-gray-300 text-red-600 focus:ring-red-500"
            />
            Show dismissed ({dismissedCount})
          </label>
        )}
        <span className="text-sm text-gray-500">
          {filtered.length} of {orders.length}
        </span>
      </div>

      {/* Needs follow-up: close long-waiting requests in one go, no emails. */}
      {followUp && waitingCount > 0 && <BulkCloseOld orders={orders} nowIso={nowIso} />}

      {/* Table */}
      <div className="rounded-xl border border-gray-200 bg-white overflow-hidden">
        <div className="overflow-auto max-h-[640px]">
          {/* Five wrapping columns instead of nine side by side, so the table
              fits the page without scrolling sideways (2026-12-10). */}
          <table className="w-full table-fixed text-left text-sm">
            <thead className="sticky top-0 border-b border-gray-200 bg-gray-50">
              <tr>
                <th className="w-[26%] px-4 py-3 text-xs font-semibold uppercase tracking-wide text-gray-500">Order</th>
                <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wide text-gray-500">Customer</th>
                <th className="w-[24%] px-4 py-3 text-xs font-semibold uppercase tracking-wide text-gray-500">Status &amp; owner</th>
                <th className="w-28 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-gray-500">QuickBooks</th>
                <th className="w-36 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-gray-500">Sales order</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filtered.map((o) => (
                <tr key={o.id} className="hover:bg-gray-50">
                  <td className="px-4 py-3 align-top">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Link
                        href={`/admin/orders/${o.id}`}
                        className="font-mono text-xs font-semibold text-red-600 hover:text-red-700"
                      >
                        {o.reference_code}
                      </Link>
                      {(() => {
                        // Matches both the current "[Ship by DATE]" prefix and
                        // the older "[Needed by DATE]" one, for orders placed
                        // before the field was relabeled.
                        const m = o.notes?.match(/^\[(?:Ship by|Needed by) (\d{4}-\d{2}-\d{2})\]/)
                        return m && (
                          <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700">
                            Ship by {m[1]}
                          </span>
                        )
                      })()}
                      {o.applied_tier_code && (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                          {tierLabel(o.applied_tier_code)}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-xs text-gray-600">
                      {formatDate(o.created_at)} · {o.order_items?.[0]?.count ?? 0} item{(o.order_items?.[0]?.count ?? 0) === 1 ? '' : 's'} ·{' '}
                      <span className="font-semibold text-gray-900">{formatPrice(o.subtotal_cents)}</span>
                    </div>
                  </td>
                  <td className="px-4 py-3 align-top text-gray-800">
                    <div className="break-words font-medium">{o.customer_company || o.customer_name}</div>
                    {o.customer_company && <div className="text-xs text-gray-500">{o.customer_name}</div>}
                    {isWaiting(o) && describeHint(hints.get(o.id)) && (
                      <div className="mt-1 text-xs text-amber-700">{describeHint(hints.get(o.id))}</div>
                    )}
                  </td>
                  <td className="px-4 py-3 align-top">
                    {o.dismissed_at ? (
                      <span className="inline-flex rounded-full bg-gray-200 px-2.5 py-1 text-xs font-semibold text-gray-600">
                        Dismissed: {isDismissReason(o.dismissed_reason) ? DISMISS_REASON_LABELS[o.dismissed_reason] : o.dismissed_reason}
                      </span>
                    ) : (
                      <div className="flex flex-col items-start">
                        <OrderStatusBadge status={o.status} />
                        {shipped.has(o.id) && (
                          <span className="mt-1 ml-1 inline-flex rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-semibold text-green-800">Shipped</span>
                        )}
                        {held.has(o.id) && (
                          <span className="mt-1 inline-flex rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900">Waiting for manager</span>
                        )}
                        {isWaiting(o) && <WaitBadge createdAt={o.created_at} nowIso={nowIso} />}
                        {followUp && isWaiting(o) && (
                          <div className="mt-2">
                            <QuietCloseControls id={o.id} canDuplicate={(hints.get(o.id)?.later.length ?? 0) > 0 || !!hints.get(o.id)?.possibleDuplicateOf} />
                          </div>
                        )}
                      </div>
                    )}
                    <div className="mt-1.5 text-xs text-gray-600" title={o.assigned_rep_email ?? undefined}>
                      {o.assigned_rep_email ? `Owner: ${o.assigned_rep_email.split('@')[0]}` : <span className="text-gray-500">Unassigned</span>}
                    </div>
                  </td>
                  <td className="px-4 py-3 align-top">
                    <EnteredInQbToggle id={o.id} initial={o.entered_in_qb} variant="cell" />
                  </td>
                  <td className="px-4 py-3 align-top">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/admin/orders/${o.id}/print`}
                        target="_blank"
                        className="rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-semibold text-gray-700 hover:bg-gray-50"
                      >
                        Print ↗
                      </Link>
                      <a
                        href={`/admin/api/orders/${o.id}/excel`}
                        className="rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-semibold text-gray-700 hover:bg-gray-50"
                      >
                        Excel
                      </a>
                    </div>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-sm text-gray-500">
                    {orders.length === 0 ? 'No order requests yet.' : 'No orders match your filters.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
