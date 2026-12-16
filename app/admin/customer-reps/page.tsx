import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { listActiveRepEmails } from '@/lib/reps'
import { emailsOf, filterCustomers, initialsSummary, loadCodeEvidence, loadCustomerReps, REP_SOURCE_LABEL, type CustomerWithRep, type RepSource } from '@/lib/customer-reps'
import { suggestReps } from '@/lib/rep-code-suggestions'
import { loadQbRepNames } from '@/lib/qb-sales-reps'
import { answersForAdmin, loadRepCodeAnswers } from '@/lib/rep-code-questions'
import RepInitialsPanel from './RepInitialsPanel'
import CustomerRepTable, { type RepRow } from './CustomerRepTable'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Customer sales reps' }

export const dynamic = 'force-dynamic'

const PAGE_SIZE = 100

// Who is each QuickBooks customer's sales rep (migration 0101, lib/customer-reps.ts).
export default async function CustomerRepsPage({ searchParams }: { searchParams: Promise<{ rep?: string; source?: string; q?: string; page?: string }> }) {
  const sp = await searchParams
  const db = getAdminClient()
  let data: Awaited<ReturnType<typeof loadCustomerReps>> | null = null
  let loadError = false
  try {
    data = await loadCustomerReps(db)
  } catch (err) {
    console.error('[admin/customer-reps]', err instanceof Error ? err.message : err)
    loadError = true
  }
  const reps = await listActiveRepEmails(db).catch(() => [] as string[])
  const all: CustomerWithRep[] = data?.customers ?? []
  // Suggested rep for each unmapped QuickBooks Rep code (lib/rep-code-suggestions.ts).
  const summary = data ? initialsSummary(data.customers, data.ctx.initialsMap) : []
  const evidence = data ? await loadCodeEvidence(db, data.customers, data.ctx.profileRepByEmail, reps).catch(() => new Map()) : new Map()
  // Who each code is, from QuickBooks' sales rep list (migration 0108).
  const qbReps = await loadQbRepNames(db)
  const qbNames = new Map([...qbReps.byCode].map(([k, v]) => [k, v.name]))
  const suggestions = Object.fromEntries(suggestReps({ codes: summary.map((s) => s.initials), mapped: data?.ctx.initialsMap ?? new Map(), reps, evidence, qbNames }))
  // Reps' own answers to "is this code you?" (migration 0109).
  const repAnswers = data ? answersForAdmin((await loadRepCodeAnswers(db)).answers, data.ctx.initialsMap) : {}
  const repNames = Object.fromEntries([...qbReps.byCode].map(([k, v]) => [k, v]))
  const filter = { rep: sp.rep ?? '', source: sp.source ?? '', q: sp.q ?? '' }
  const filtered = filterCustomers(all, filter)
  const page = Math.max(1, Number(sp.page) || 1)
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const shown = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  // Last order + website tier for the customers on this page only.
  const emails = [...new Set(shown.flatMap((c) => emailsOf(c.email)))]
  const lastOrder = new Map<string, string>()
  const tierByEmail = new Map<string, string>()
  if (emails.length) {
    const [{ data: orders }, { data: profiles }] = await Promise.all([
      db.from('order_requests').select('customer_email, created_at').in('customer_email', emails).is('dismissed_at', null).order('created_at', { ascending: false }).limit(2000),
      db.from('customers').select('email, price_tier_code').in('email', emails),
    ])
    for (const o of orders ?? []) { const k = String(o.customer_email).toLowerCase(); if (!lastOrder.has(k)) lastOrder.set(k, o.created_at) }
    for (const p of profiles ?? []) if (p.price_tier_code) tierByEmail.set(String(p.email).toLowerCase(), p.price_tier_code)
  }
  const rows: RepRow[] = shown.map((c) => {
    const es = emailsOf(c.email)
    return {
      listId: c.listId, name: c.companyName || c.fullName, fullName: c.fullName, email: c.email, phone: c.phone,
      qbRep: c.salesRep, rep: c.rep, source: c.source,
      lastOrder: es.map((e) => lastOrder.get(e)).filter(Boolean).sort().at(-1) ?? null,
      tier: es.map((e) => tierByEmail.get(e)).find(Boolean) ?? null,
    }
  })

  const withRep = all.filter((c) => c.rep).length
  const perRep = new Map<string, number>()
  for (const c of all) if (c.rep) perRep.set(c.rep, (perRep.get(c.rep) ?? 0) + 1)
  const qs = (over: Record<string, string>) => {
    const p = new URLSearchParams({ ...filter, ...over })
    for (const [k, v] of [...p]) if (!v) p.delete(k)
    const s = p.toString()
    return s ? `?${s}` : '?'
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <Link href="/admin" className="text-sm text-red-600 underline hover:text-red-700">← Admin</Link>
      <h1 className="mt-1 text-2xl font-bold text-gray-900">Customer sales reps</h1>
      <p className="mt-1 max-w-3xl text-sm text-gray-600">
        Every QuickBooks customer and their rep: from QuickBooks&apos; Rep field (mapped below) unless set here, which wins.
        Changes here don&apos;t touch QuickBooks.
      </p>

      {data?.migrationMissing && (
        <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Reps can&apos;t be read or set yet: run <code className="font-mono">supabase/migrations/0101_customer_reps.sql</code> in the
          Supabase SQL editor, then run a customer pull on <Link href="/admin/quickbooks/customers" className="font-medium underline">QuickBooks → Customers</Link> so
          each customer&apos;s QuickBooks Rep is read in.
        </p>
      )}
      {loadError ? (
        <p className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">Couldn&apos;t load the QuickBooks customer list. Please reload.</p>
      ) : (
        <>
          <div className="mt-5 flex flex-wrap gap-3 text-sm">
            <Link href={qs({ rep: '', page: '' })} className="rounded-lg border border-gray-200 bg-white px-4 py-2"><span className="block text-xs text-gray-600">QuickBooks customers</span><span className="text-lg font-semibold text-gray-900">{all.length.toLocaleString()}</span></Link>
            <Link href={qs({ rep: 'any', page: '' })} className="rounded-lg border border-gray-200 bg-white px-4 py-2"><span className="block text-xs text-gray-600">With a rep</span><span className="text-lg font-semibold text-gray-900">{withRep.toLocaleString()}</span></Link>
            <Link href={qs({ rep: 'none', page: '' })} className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2"><span className="block text-xs text-amber-800">Without a rep</span><span className="text-lg font-semibold text-amber-900">{(all.length - withRep).toLocaleString()}</span></Link>
            {[...perRep].sort((a, b) => b[1] - a[1]).map(([rep, n]) => (
              <Link key={rep} href={qs({ rep, page: '' })} className="rounded-lg border border-gray-200 bg-white px-4 py-2"><span className="block text-xs text-gray-600">{rep}</span><span className="text-lg font-semibold text-gray-900">{n.toLocaleString()}</span></Link>
            ))}
          </div>

          {!data?.migrationMissing && data && <RepInitialsPanel summary={summary} reps={reps} suggestions={suggestions} qbNames={repNames} qbNamesPulledAt={qbReps.pulledAt} answers={repAnswers} />}

          <form method="get" className="mt-6 flex flex-wrap items-end gap-3 text-sm" aria-label="Filter customers">
            <div>
              <label htmlFor="cr-q" className="mb-1 block text-xs font-medium text-gray-700">Search</label>
              <input id="cr-q" name="q" defaultValue={filter.q} placeholder="Name, email or phone" className="w-64 rounded-md border border-gray-300 px-3 py-1.5" />
            </div>
            <div>
              <label htmlFor="cr-rep" className="mb-1 block text-xs font-medium text-gray-700">Rep</label>
              <select id="cr-rep" name="rep" defaultValue={filter.rep} className="rounded-md border border-gray-300 bg-white px-2 py-1.5">
                <option value="">All customers</option>
                <option value="none">No rep</option>
                <option value="any">Has a rep</option>
                {reps.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="cr-source" className="mb-1 block text-xs font-medium text-gray-700">Rep comes from</label>
              <select id="cr-source" name="source" defaultValue={filter.source} className="rounded-md border border-gray-300 bg-white px-2 py-1.5">
                <option value="">Anywhere</option>
                {(Object.keys(REP_SOURCE_LABEL) as RepSource[]).map((s) => <option key={s} value={s}>{REP_SOURCE_LABEL[s]}</option>)}
              </select>
            </div>
            <button type="submit" className="rounded-md bg-gray-900 px-4 py-1.5 font-semibold text-white hover:bg-gray-700">Filter</button>
            <p className="text-gray-600">{filtered.length.toLocaleString()} match{filtered.length === 1 ? '' : 'es'}</p>
          </form>

          <CustomerRepTable rows={rows} reps={reps} disabled={!!data?.migrationMissing} />

          {pages > 1 && (
            <nav aria-label="Pages" className="mt-4 flex items-center gap-3 text-sm">
              {page > 1 ? <Link href={qs({ page: String(page - 1) })} className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-gray-700 hover:bg-gray-50">← Prev</Link> : <span aria-disabled="true" className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-1.5 text-gray-500">← Prev</span>}
              <span className="text-gray-600">Page {page} of {pages}</span>
              {page < pages ? <Link href={qs({ page: String(page + 1) })} className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-gray-700 hover:bg-gray-50">Next →</Link> : <span aria-disabled="true" className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-1.5 text-gray-500">Next →</span>}
            </nav>
          )}
        </>
      )}
    </div>
  )
}
