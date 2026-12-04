import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import DescriptionReviewTable, { type DescriptionReviewRow } from '@/components/admin/DescriptionReviewTable'

export const dynamic = 'force-dynamic'

// Description review queue (migration 0082). Each row is a description
// written from the product's photo, with anything the photo showed that
// disagrees with the record. Approve writes it to the catalog; Skip leaves
// the product without one.
export default async function DescriptionReviewPage() {
  const db = getAdminClient()
  const { data, error } = await db
    .from('description_review_items')
    .select('id, batch, sku, proposed, problem, status, decided_description, product:products!description_review_items_product_id_fkey(id, name, description, image_url, manually_hidden)')
    .order('created_at', { ascending: true })
  const rows = (data ?? []) as unknown as DescriptionReviewRow[]

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-6xl mx-auto px-4 py-10">
        <Link href="/admin" className="text-sm text-gray-500 hover:text-gray-700">← Back to Dashboard</Link>
        <h1 className="mt-2 text-2xl font-bold text-gray-900">Description Review</h1>
        <p className="mt-1 text-sm text-gray-500">
          Each description was written from the product&apos;s photo. Check it against the photo, edit it if needed, and click Approve,
          or Skip to leave the product without one. Rows with a note are where the photo disagreed with the product&apos;s name or details.
          Approve only writes if the product still has no description of its own. Products on the website are listed first;
          Approve all approves the rows without a note in one go.
        </p>
        {error ? (
          <p className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            Couldn&apos;t load the review list. If migration 0082 hasn&apos;t been applied yet, apply it first.
          </p>
        ) : (
          <div className="mt-6">
            <DescriptionReviewTable rows={rows} />
          </div>
        )}
      </div>
    </div>
  )
}
