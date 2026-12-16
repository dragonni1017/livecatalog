import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import BinAssignUpload from '@/components/admin/BinAssignUpload'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Assign bins' }

export const dynamic = 'force-dynamic'

// Each product's pick bin (migration 0118), from the warehouse's SKU-to-bin
// spreadsheet. Upload -> preview -> apply (lib/pick-bins.ts,
// /admin/api/bins/assign). One pick bin per product.

export default async function BinAssignPage() {
  const db = getAdminClient()
  const [{ count: total }, assigned] = await Promise.all([
    db.from('products').select('id', { count: 'exact', head: true }).eq('is_active', true).eq('manually_hidden', false),
    db.from('products').select('id', { count: 'exact', head: true }).eq('is_active', true).eq('manually_hidden', false).not('pick_bin_id', 'is', null),
  ])
  // A failed count comes back null with no error from a HEAD request
  // (CLAUDE.md): null here means migration 0118 hasn't run.
  const ready = assigned.count != null

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-4xl px-4 py-10">
        <Link href="/admin/bins" className="text-sm text-gray-500 transition-colors hover:text-gray-700">
          ← Bin Capacity
        </Link>
        <h1 className="mt-2 text-2xl font-bold text-gray-900">Assign products to bins</h1>
        <p className="mt-1 text-sm text-gray-600">
          Upload the warehouse&apos;s spreadsheet with a <strong>SKU</strong> column and a <strong>Bin</strong> column (bin codes
          like <span className="font-mono">1314-08-1</span>). You&apos;ll see what would change before anything is saved. One
          pick bin per product; uploading a product again moves it.
        </p>

        {ready ? (
          <>
            <p className="mt-4 text-sm text-gray-700">
              <span className="font-semibold text-gray-900">{(assigned.count ?? 0).toLocaleString()}</span> of{' '}
              {(total ?? 0).toLocaleString()} shown products have a pick bin.{' '}
              <a href="/admin/api/bins/assign" className="text-red-600 underline hover:text-red-700">Download the current list (CSV)</a>
            </p>
            <div className="mt-6">
              <BinAssignUpload />
            </div>
          </>
        ) : (
          <p className="mt-6 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Not set up yet: run migration <span className="font-mono">0118_product_pick_bin.sql</span> in the Supabase SQL editor.
          </p>
        )}
      </div>
    </div>
  )
}
