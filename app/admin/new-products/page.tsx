import Link from 'next/link'
import NewProductsByList from '@/components/admin/NewProductsByList'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'New products' }

export const dynamic = 'force-dynamic'

// Add new products from a list of SKUs -- the way in for products that didn't
// arrive on a container list (Receiving handles those). Replaces the
// command-line chain create-products-from-qb -> fill sheet -> import ->
// apply-qb-product-create for everyday use. ?skus=A,B,C pre-fills the list and
// looks it up (the "Create" buttons on /admin/quickbooks-changes link here).
export default async function AdminNewProductsPage({ searchParams }: { searchParams: Promise<{ skus?: string }> }) {
  const { skus } = await searchParams
  const initialText = (skus ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z0-9._-]{1,40}$/.test(s))
    .slice(0, 100)
    .join('\n')
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-7xl mx-auto px-4 py-10">
        <div className="mb-6">
          <Link href="/admin" className="text-sm text-gray-500 hover:text-gray-700 transition-colors">
            ← Back to Dashboard
          </Link>
          <h1 className="mt-2 text-2xl font-bold text-gray-900">New products</h1>
          <p className="mt-1 max-w-3xl text-sm text-gray-500">
            Paste SKUs (barcodes optional). The app proposes name, pack size, category, barcode and carton size from
            QuickBooks, container lists and similar SKUs; fix the table, then create. Each goes into Erply and the catalog,
            hidden and flagged for a photo, priced from QuickBooks if it has a price (otherwise $0). Container arrivals are
            easier through <Link href="/admin/receiving" className="underline">Receiving</Link>.
          </p>
        </div>
        <NewProductsByList initialText={initialText} />
      </div>
    </div>
  )
}
