import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import type { SuggestStatus } from '@/lib/customer-info-suggestions'
import { loadSuggestions, SuggestionsUnavailableError, type SuggestionView } from '@/lib/customer-info-suggestions-db'
import SuggestionsTable from './SuggestionsTable'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Customer info from reps' }

export const dynamic = 'force-dynamic'

const TABS: { key: SuggestStatus | 'all'; label: string }[] = [
  { key: 'open', label: 'Open' },
  { key: 'done', label: 'Done' },
  { key: 'dismissed', label: 'Dismissed' },
  { key: 'all', label: 'All' },
]

// Missing customer info suggested by reps (migration 0103,
// lib/customer-info-suggestions.ts). The office keys it into QuickBooks, then
// marks it done; the next customer pull brings it onto the site.
export default async function CustomerInfoPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const sp = await searchParams
  const status = (TABS.find((t) => t.key === sp.status)?.key ?? 'open') as SuggestStatus | 'all'
  let rows: SuggestionView[] = []
  let problem: string | null = null
  try {
    rows = await loadSuggestions(getAdminClient(), status)
  } catch (err) {
    problem = err instanceof SuggestionsUnavailableError ? err.message : 'Could not load the suggestions.'
    if (!(err instanceof SuggestionsUnavailableError)) console.error('[admin/customer-info]', err instanceof Error ? err.message : err)
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-6xl px-4 py-8">
        <Link href="/admin" className="text-sm text-red-600 hover:text-red-700">← Admin</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Customer info from reps</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">
          Contact details reps added for their QuickBooks customers. Key them into QuickBooks and mark them done; after the next
          customer pull, &ldquo;In QuickBooks&rdquo; turns green.
        </p>
        <nav aria-label="Status" className="mt-5 flex flex-wrap gap-2 text-sm">
          {TABS.map((t) => (
            <Link
              key={t.key}
              href={t.key === 'open' ? '/admin/customer-info' : `/admin/customer-info?status=${t.key}`}
              aria-current={t.key === status ? 'page' : undefined}
              className={`rounded-full border px-3 py-1 ${t.key === status ? 'border-red-700 bg-red-700 text-white' : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50'}`}
            >
              {t.label}
            </Link>
          ))}
        </nav>
        {problem ? (
          <p className="mt-6 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900">{problem}</p>
        ) : (
          <SuggestionsTable key={status} initial={rows} status={status} />
        )}
      </div>
    </div>
  )
}
