import Link from 'next/link'
import type { RepSales, Mover } from '@/lib/rep-sales'

// Rep home "Your sales" (lib/rep-sales.ts): invoiced sales of the rep's
// current customers, from QuickBooks invoice headers pulled weekly.

const money = (cents: number) => '$' + Math.round(cents / 100).toLocaleString('en-US')

function Change({ now, before, label }: { now: number; before: number; label: string }) {
  const pct = before > 0 ? Math.round(((now - before) / before) * 100) : null
  const tone = now > before ? 'text-green-700' : now < before ? 'text-red-700' : 'text-gray-600'
  return (
    <span className={`text-xs ${tone}`}>
      {pct === null ? (now > 0 ? 'none before' : '') : `${pct > 0 ? '+' : ''}${pct}%`} vs {label} ({money(before)})
    </span>
  )
}

function Movers({ title, list, label }: { title: string; list: Mover[]; label: string }) {
  if (list.length === 0) return null
  return (
    <div>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-600">{title}</h3>
      <ul aria-label={label} className="mt-1 space-y-1 text-sm">
        {list.map((m) => (
          <li key={m.listId} className="flex flex-wrap items-baseline justify-between gap-x-2">
            <Link href={`/rep/customers/${encodeURIComponent(m.listId)}`} className="text-red-700 underline">{m.name}</Link>
            <span className="text-xs text-gray-600">
              {money(m.earlierCents)} → {money(m.recentCents)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export default function YourSales({ sales }: { sales: RepSales & { asOf: string | null } }) {
  const tile = 'rounded-xl border border-gray-200 bg-white p-4'
  return (
    <section aria-labelledby="sales-h" className="mb-8">
      <h2 id="sales-h" className="mb-1 text-base font-semibold text-gray-900">Your sales</h2>
      <p className="mb-3 text-xs text-gray-600">
        Invoiced in QuickBooks (subtotals) for your current customers
        {sales.asOf ? `, as of the pull on ${new Date(sales.asOf).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}. Pulled
        weekly, so the last few days may be missing.
      </p>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <li className={tile}>
          <span className="block text-2xl font-bold text-gray-900">{money(sales.monthToDateCents)}</span>
          <span className="block text-sm text-gray-600">This month so far</span>
          <Change now={sales.monthToDateCents} before={sales.lastMonthSameDaysCents} label="same days last month" />
        </li>
        <li className={tile}>
          <span className="block text-2xl font-bold text-gray-900">{money(sales.last30Cents)}</span>
          <span className="block text-sm text-gray-600">Last 30 days</span>
          <Change now={sales.last30Cents} before={sales.prior30Cents} label="the 30 before" />
        </li>
        <li className={tile}>
          <span className="block text-2xl font-bold text-gray-900">{money(sales.total12Cents)}</span>
          <span className="block text-sm text-gray-600">Last 12 months</span>
        </li>
      </ul>
      {(sales.top.length > 0 || sales.risers.length > 0 || sales.drops.length > 0) && (
        <div className="mt-4 grid gap-4 rounded-xl border border-gray-200 bg-white p-4 sm:grid-cols-3">
          {sales.top.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-600">Top customers, 90 days</h3>
              <ol aria-label="Top customers in the last 90 days" className="mt-1 space-y-1 text-sm">
                {sales.top.map((t) => (
                  <li key={t.listId} className="flex flex-wrap items-baseline justify-between gap-x-2">
                    <Link href={`/rep/customers/${encodeURIComponent(t.listId)}`} className="text-red-700 underline">{t.name}</Link>
                    <span className="text-xs text-gray-600">{money(t.cents)}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
          <Movers title="Growing (90 days vs the 90 before)" list={sales.risers} label="Customers buying more" />
          <Movers title="Buying less (90 days vs the 90 before)" list={sales.drops} label="Customers buying less" />
        </div>
      )}
    </section>
  )
}
