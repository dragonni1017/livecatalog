import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getAdminClient } from '@/lib/supabase'
import { loadCount } from '@/lib/stock-count-db'
import StockCountScreen from '@/components/admin/StockCountScreen'
import StockCountReview from '@/components/admin/StockCountReview'
import { loadReview } from '@/lib/stock-count-apply'

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const c = await loadCount(getAdminClient(), (await params).id).catch(() => null)
  return { title: c ? `Count ${c.label}` : 'Stock count' }
}

// One count: the phone count screen while open (components/admin/StockCountScreen.tsx),
// then review and apply (components/admin/StockCountReview.tsx).
export default async function StockCountDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  const db = getAdminClient()
  const count = await loadCount(db, id)
  if (!count) notFound()
  const review = count.status === 'open' ? null : await loadReview(db, id)
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-2xl px-4 py-4">
        <Link href="/admin/count" className="text-sm text-gray-500 transition-colors hover:text-gray-700">← All counts</Link>
        {review ? <StockCountReview review={review} /> : <StockCountScreen count={count} />}
      </div>
    </div>
  )
}
