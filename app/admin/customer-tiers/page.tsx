import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { buildEvidence, filterCustomers, loadErplyCustomers, loadEvidenceSources, tierChoice, TIER_CHOICES, type EvidenceFilter } from '@/lib/customer-tiers'
import CustomerTiersTable, { type TierRow } from '@/components/admin/CustomerTiersTable'

export const dynamic = 'force-dynamic'

// Customer tiers (migration 0086, lib/customer-tiers.ts). Every Erply customer
// with its tier and what we know about it; the owner picks tiers here, which
// sets Erply's customer group (its price list) and the lyusa.app tier.
const PAGE_SIZE = 100
const HAS: { value: EvidenceFilter; label: string }[] = [
  { value: 'any', label: 'Anyone' },
  { value: 'quickbooks', label: 'In QuickBooks' },
  { value: 'orders', label: 'Ordered on lyusa.app' },
  { value: 'cert', label: 'Resale certificate' },
  { value: 'lyusa', label: 'Has a ly-usa.com account' },
  { value: 'none', label: 'None of these' },
]

export default async function CustomerTiersPage({
  searchParams,
}: {
  searchParams: Promise<{ tier?: string; q?: string; has?: string; page?: string }>
}) {
  const sp = await searchParams
  const db = getAdminClient()
  let rows, sources
  try {
    ;[rows, sources] = await Promise.all([loadErplyCustomers(db), loadEvidenceSources(db)])
  } catch (err) {
    return (
      <Shell>
        <p className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          Couldn&apos;t load customers ({err instanceof Error ? err.message : 'error'}). If migration 0086 hasn&apos;t been applied yet, apply it first.
        </p>
      </Shell>
    )
  }

  const evidence = buildEvidence(rows, sources)
  const has = (HAS.find((h) => h.value === sp.has)?.value ?? 'any') as EvidenceFilter
  const filtered = filterCustomers(rows, evidence, { tier: sp.tier, q: sp.q, has })
    .sort((a, b) => (a.company || a.name || '').localeCompare(b.company || b.name || '') || Number(a.customer_id) - Number(b.customer_id))
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const page = Math.min(pages, Math.max(1, Number(sp.page) || 1))
  const pageRows: TierRow[] = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((r) => ({ ...r, customer_id: Number(r.customer_id), evidence: evidence.get(Number(r.customer_id))! }))

  const counts = new Map<string, number>()
  for (const r of rows) {
    const k = tierChoice(r.group_name) ? r.group_name! : 'other'
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  const pulledAt = rows.reduce<string | null>((m, r) => (!m || r.pulled_at > m ? r.pulled_at : m), null)
  const href = (o: Record<string, string | undefined>) => {
    const p = new URLSearchParams()
    for (const [k, v] of Object.entries({ tier: sp.tier, q: sp.q, has: sp.has, ...o })) if (v) p.set(k, v)
    const s = p.toString()
    return `/admin/customer-tiers${s ? `?${s}` : ''}`
  }
  const chip = (active: boolean) => `rounded-full px-3 py-1 text-xs font-semibold ${active ? 'bg-gray-900 text-white' : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-100'}`

  return (
    <Shell>
      <div className="mt-4 flex flex-wrap gap-2">
        <Link href={href({ tier: undefined, page: undefined })} className={chip(!sp.tier)}>All {rows.length}</Link>
        {TIER_CHOICES.map((t) => (
          <Link key={t.group} href={href({ tier: t.group, page: undefined })} className={chip(sp.tier === t.group)}>
            {t.label} {counts.get(t.group) ?? 0}
          </Link>
        ))}
        {(counts.get('other') ?? 0) > 0 && (
          <Link href={href({ tier: 'other', page: undefined })} className={chip(sp.tier === 'other')}>No tier {counts.get('other')}</Link>
        )}
      </div>

      <form className="mt-4 flex flex-wrap items-end gap-3" action="/admin/customer-tiers">
        {sp.tier && <input type="hidden" name="tier" value={sp.tier} />}
        <label className="text-xs text-gray-500">
          Search
          <input name="q" defaultValue={sp.q ?? ''} placeholder="Company, name, email or Erply id" className="mt-1 block w-72 rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-900" />
        </label>
        <label className="text-xs text-gray-500">
          Known about them
          <select name="has" defaultValue={has} className="mt-1 block rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-900">
            {HAS.map((h) => <option key={h.value} value={h.value}>{h.label}</option>)}
          </select>
        </label>
        <button className="rounded-lg bg-gray-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-gray-700">Filter</button>
      </form>

      <div className="mt-6">
        <CustomerTiersTable
          rows={pageRows}
          matchingIds={filtered.map((r) => Number(r.customer_id))}
          pulledAt={pulledAt}
          empty={rows.length === 0}
        />
      </div>

      {pages > 1 && (
        <div className="mt-4 flex items-center gap-3 text-sm">
          {page > 1 && <Link href={href({ page: String(page - 1) })} className="text-red-600 hover:underline">← Previous</Link>}
          <span className="text-gray-500">Page {page} of {pages} ({filtered.length} customers)</span>
          {page < pages && <Link href={href({ page: String(page + 1) })} className="text-red-600 hover:underline">Next →</Link>}
        </div>
      )}
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-6xl mx-auto px-4 py-10">
        <Link href="/admin" className="text-sm text-gray-500 hover:text-gray-700">← Back to Dashboard</Link>
        <h1 className="mt-2 text-2xl font-bold text-gray-900">Customer Tiers</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-500">
          Which price each customer gets. A tier is Erply&apos;s customer group: Wholesale pays case ×1.2, Distribution Chain ×1.1,
          Exclusive ×1.5, Retail the retail price. Setting one here changes Erply (read back to confirm) and the customer&apos;s
          lyusa.app tier for the same email; ly-usa.com&apos;s role follows with the daily customer sync. Nothing is suggested:
          the columns show what we know about each customer.
        </p>
        {children}
      </div>
    </div>
  )
}
