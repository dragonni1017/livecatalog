import type { Metadata } from 'next'
import { getAdminClient } from '@/lib/supabase'
import { isShareToken } from '@/lib/quotes'
import QuoteView from '@/components/catalog/QuoteView'

export const dynamic = 'force-dynamic'
// A private link: never in search results.
export const metadata: Metadata = { title: 'Your quote', robots: { index: false, follow: false } }

function Gone() {
  return (
    <div className="mx-auto max-w-xl py-16 text-center">
      <h1 className="text-xl font-bold text-gray-900">This quote link isn&apos;t active</h1>
      <p className="mt-2 text-sm text-gray-600">It may have been replaced or withdrawn. Please contact your sales rep for a current quote.</p>
    </div>
  )
}

// /quote/<token>: a rep's saved order shared with the customer (lib/quotes.ts,
// migration 0117). The random token is the key; no login. Prices are the
// snapshot made when it was shared.
export default async function QuotePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!isShareToken(token)) return <Gone />
  const { data: q, error } = await getAdminClient()
    .from('saved_orders')
    .select('label, owner_email, contact, notes, po_number, shared_at, quote_snapshot, customer_response, customer_response_at, submitted_at')
    .eq('share_token', token)
    .maybeSingle()
  if (error || !q || !q.quote_snapshot) return <Gone />

  return <QuoteView token={token} q={q} />
}
