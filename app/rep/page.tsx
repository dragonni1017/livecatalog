import Link from 'next/link'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { formatTierRule } from '@/lib/order-rules'
import { caseMultiplierOf } from '@/lib/customer-pricing'
import SignOutButton from '@/components/rep/SignOutButton'
import RepCodeQuestions from '@/components/rep/RepCodeQuestions'
import { loadRepSummary, type RepSummary } from '@/lib/rep-summary'
import { money, shortDate } from '@/lib/customer-activity'
import YourSales from '@/components/rep/YourSales'
import type { Metadata } from 'next'

// A layout's title template only applies below it, not to this page.
export const metadata: Metadata = { title: { absolute: 'Rep home · L & Y USA' } }

export const dynamic = 'force-dynamic'

// Rep account page — 2FA setup, sign out, and a reference table of the
// tiers selectable from the header TierSwitcher on every catalog page.
// Ordering itself happens on the regular storefront (reps browse the same
// pages as everyone else, with a tier dropdown in the header changing
// prices shown/charged), not on a separate rep-only page.
export default async function RepHomePage() {
  const user = await getSessionUser()
  const db = getAdminClient()
  const { data: tiers } = await db
    .from('price_tiers')
    .select('code, label, discount_percent, case_multiplier, active')
    .order('display_order')
  // The rep's own week at a glance (lib/rep-summary.ts). Left out if it can't load.
  const me = (user?.email ?? '').trim().toLowerCase()
  let summary: RepSummary | null = null
  if (me && user?.id) {
    try {
      summary = await loadRepSummary(db, me, user.id)
    } catch (err) {
      console.error('[rep] summary:', err instanceof Error ? err.message : err)
    }
  }
  const tile = 'block rounded-xl border border-gray-200 bg-white p-4 hover:border-red-300 hover:bg-red-50/40'

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-2xl mx-auto px-4 py-10">
        <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-gray-900">Rep Account</h1>
            <p className="text-sm text-gray-500 mt-1 break-all">Signed in as {user?.email}</p>
          </div>
          <nav aria-label="Rep pages" className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Link
              href="/"
              className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700"
            >
              Browse catalog
            </Link>
            <Link href="/rep/guide" className="text-sm text-gray-500 hover:text-gray-700 underline">
              Quick start
            </Link>
            <Link
              href="/rep/quotes"
              className="text-sm text-gray-500 hover:text-gray-700 underline"
            >
              My quotes
            </Link>
            <Link
              href="/rep/customers"
              className="text-sm text-gray-500 hover:text-gray-700 underline"
            >
              My customers
            </Link>
            <Link
              href="/saved-orders"
              className="text-sm text-gray-500 hover:text-gray-700 underline"
            >
              Saved orders
            </Link>
            <Link
              href="/rep/order-guides"
              className="text-sm text-gray-500 hover:text-gray-700 underline"
            >
              Customer order guides
            </Link>
            <Link
              href="/rep/line-card"
              className="text-sm text-gray-500 hover:text-gray-700 underline"
            >
              Line card PDF
            </Link>
            <Link
              href="/rep/2fa-setup"
              className="text-sm text-gray-500 hover:text-gray-700 underline"
            >
              2FA setup
            </Link>
            <SignOutButton />
          </nav>
        </div>

        {summary?.codes && <RepCodeQuestions questions={summary.codes.questions} waiting={summary.codes.waiting} />}

        {summary && (
          <section aria-labelledby="week-h" className="mb-8">
            <h2 id="week-h" className="mb-3 text-base font-semibold text-gray-900">Your customers</h2>
            {summary.customers === 0 ? (
              <p className="rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-700">
                No customers are assigned to you yet. {summary.codes?.questions.length ? 'Answer which QuickBooks Rep code is yours above, and the office will confirm it.' : summary.codes?.waiting.length ? 'The office will confirm your Rep code soon.' : 'Ask the office to match your QuickBooks Rep code to your account on Customer sales reps.'}
              </p>
            ) : (
              <>
                <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <li><Link href="/rep/customers" className={tile}><span className="block text-2xl font-bold text-gray-900">{summary.customers.toLocaleString()}</span><span className="text-sm text-gray-600">My customers</span></Link></li>
                  {summary.quiet && (
                    <li><Link href="/rep/customers?quiet=60" className={tile}><span className="block text-2xl font-bold text-gray-900">{summary.quiet.q60.toLocaleString()}</span><span className="text-sm text-gray-600">Gone quiet 60+ days ({summary.quiet.q90} for 90+) · bought {money(summary.quiet.cents60)}</span></Link></li>
                  )}
                  {summary.callsThisWeek !== null && (
                    <li className="rounded-xl border border-gray-200 bg-white p-4"><span className="block text-2xl font-bold text-gray-900">{summary.callsThisWeek}</span><span className="text-sm text-gray-600">Calls logged this week</span></li>
                  )}
                  {summary.savedOrders !== null && (
                    <li><Link href="/saved-orders" className={tile}><span className="block text-2xl font-bold text-gray-900">{summary.savedOrders}</span><span className="text-sm text-gray-600">Open saved orders</span></Link></li>
                  )}
                  {summary.suggestionsWaiting !== null && (
                    <li className="rounded-xl border border-gray-200 bg-white p-4"><span className="block text-2xl font-bold text-gray-900">{summary.suggestionsWaiting}</span><span className="text-sm text-gray-600">Info suggestions waiting on the office</span></li>
                  )}
                </ul>
                {summary.callNext.length > 0 && (
                  <div className="mt-4 rounded-xl border border-gray-200 bg-white p-4">
                    <h3 className="text-sm font-semibold text-gray-900">Call next</h3>
                    <p className="text-xs text-gray-600">Your biggest buyers gone quiet 60+ days, not called in the last 14 days.</p>
                    <ul aria-label="Customers to call next" className="mt-2 divide-y divide-gray-100 text-sm">
                      {summary.callNext.map((c) => (
                        <li key={c.listId} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                          <Link href={`/rep/customers/${encodeURIComponent(c.listId)}`} className="font-medium text-red-700 underline">{c.name}</Link>
                          <span className="text-xs text-gray-600">last invoice {shortDate(c.last)} ({c.days} days) · {money(c.totalCents)} in 12 mo{c.phone ? ` · ${c.phone}` : ''}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {summary.due && summary.due.customers.length > 0 && (
                  <div className="mt-4 rounded-xl border border-gray-200 bg-white p-4">
                    <h3 className="text-sm font-semibold text-gray-900">Due to reorder</h3>
                    <p className="text-xs text-gray-600">
                      {summary.due.totalCustomers.toLocaleString()} of your customers are late on items they buy regularly (from their QuickBooks invoices).
                      Open one to start an order with the due items.
                    </p>
                    <ul aria-label="Customers due to reorder" className="mt-2 divide-y divide-gray-100 text-sm">
                      {summary.due.customers.map((c) => (
                        <li key={c.listId} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                          <Link href={`/rep/customers/${encodeURIComponent(c.listId)}`} className="font-medium text-red-700 underline">{c.name}</Link>
                          <span className="text-xs text-gray-600">
                            {c.count} item{c.count === 1 ? '' : 's'} due: {c.top.join(', ')}{c.count > c.top.length ? '…' : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
          </section>
        )}

        {summary?.sales && <YourSales sales={summary.sales} />}

        <div className="rounded-xl bg-white border border-gray-200 shadow-sm p-6">
          <h2 className="text-base font-semibold text-gray-900 mb-1">Price tiers</h2>
          <p className="text-sm text-gray-500 mb-4">
            Selectable from the &quot;Rep pricing&quot; dropdown in the header while browsing.
          </p>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                <th className="py-2">Tier</th>
                <th className="py-2 text-right">Price</th>
                <th className="py-2 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {(tiers ?? []).map((t) => (
                <tr key={t.code}>
                  <td className="py-2 text-gray-900">{t.label}</td>
                  <td className="py-2 text-right tabular-nums text-gray-700">
                    {formatTierRule({ discountPct: Number(t.discount_percent), caseMultiplier: caseMultiplierOf(t) })}
                  </td>
                  <td className="py-2 text-right">
                    {t.active ? (
                      <span className="text-green-700">Active</span>
                    ) : (
                      <span className="text-gray-500">Inactive</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
