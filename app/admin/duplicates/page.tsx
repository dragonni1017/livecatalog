import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { resolveCdnImage } from '@/lib/image'
import { extractPackSpec } from '@/lib/pack'
import { DUP_DISMISS, DUP_REOPEN, dismissedGroups, findDuplicateGroups, withFlaggedGroups, type DecisionRow } from '@/lib/duplicates'
import DuplicateGroups, { type DupGroupView } from '@/components/admin/DuplicateGroups'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Duplicates' }

export const dynamic = 'force-dynamic'

interface Row {
  id: string
  sku: string
  name: string
  barcode: string | null
  stock_qty: number | null
  price_cents: number | null
  image_url: string | null
  arrived_at: string | null
}

// "Possible duplicates": visible products with the same name under different
// SKUs (lib/duplicates.ts). Hide one with the audited product PATCH, or mark
// the group "Not duplicates" (an audit row).
export default async function DuplicatesPage({ searchParams }: { searchParams: Promise<{ dismissed?: string }> }) {
  const { dismissed: showDismissed } = await searchParams
  const db = getAdminClient()
  const products: Row[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('products')
      .select('id, sku, name, barcode, stock_qty, price_cents, image_url, arrived_at')
      .eq('is_active', true)
      .eq('manually_hidden', false)
      .order('id')
      .range(from, from + 999)
    if (error) throw error
    products.push(...((data ?? []) as Row[]))
    if (!data || data.length < 1000) break
  }
  const named = products.filter((p) => p.sku && p.name)
  const groups = withFlaggedGroups(findDuplicateGroups(named), named)

  const { data: decisionData, error: decisionError } = await db
    .from('audit_log')
    .select('entity_id, action, created_at')
    .in('action', [DUP_DISMISS, DUP_REOPEN])
    .limit(5000)
  if (decisionError) throw decisionError
  const dismissed = dismissedGroups((decisionData ?? []) as DecisionRow[])

  const views: DupGroupView[] = groups.map((g) => ({
    id: g.id,
    dismissed: dismissed.has(g.id),
    reason: g.reason ?? null,
    products: g.products.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      pack: extractPackSpec(p.name),
      barcode: p.barcode,
      stock: p.stock_qty ?? 0,
      priced: (p.price_cents ?? 0) > 0,
      thumb: resolveCdnImage(p.image_url, 96),
      arrived: p.arrived_at ? p.arrived_at.slice(0, 10) : null,
    })),
  }))
  const open = views.filter((v) => !v.dismissed)
  const dismissedCount = views.length - open.length

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-5xl px-4 py-10">
        <Link href="/admin" className="text-sm text-gray-500 hover:text-gray-700">← Back to Dashboard</Link>
        <h1 className="mt-2 text-2xl font-bold text-gray-900">Possible duplicates</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">
          Products on the website with the same name under different SKUs (pack size, capitals and plurals ignored). Hide the
          extra one, or mark the group &ldquo;Not duplicates&rdquo; when they really differ; then the name should say how,
          on <Link href="/admin/products" className="underline">Products &amp; stock</Link>.
        </p>
        <p className="mt-3 text-sm text-gray-700">
          <span className="font-semibold">{open.length}</span> group{open.length === 1 ? '' : 's'} to look at
          {dismissedCount > 0 && (
            <>
              {' · '}
              {showDismissed === '1' ? (
                <Link href="/admin/duplicates" className="underline">hide the {dismissedCount} marked not duplicates</Link>
              ) : (
                <Link href="/admin/duplicates?dismissed=1" className="underline">show {dismissedCount} marked not duplicates</Link>
              )}
            </>
          )}
        </p>
        <DuplicateGroups groups={showDismissed === '1' ? views : open} />
      </div>
    </div>
  )
}
