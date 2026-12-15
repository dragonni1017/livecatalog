import type { Metadata } from 'next'
import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import type { Product } from '@/lib/types'
import { resolveCdnImage } from '@/lib/image'
import { extractPackSpec, stripCsSuffix } from '@/lib/pack'
import { unitSizes } from '@/lib/order-units'
import { meaningfulDescription } from '@/lib/product-description'
import { getDisplaySettings } from '@/lib/display-settings'
import { getActivePriceTiers } from '@/lib/rep-tier'
import { caseBreakSize } from '@/lib/customer-pricing'
import { orderOptions, parseIdsParam } from '@/lib/compare'
import StockBadge from '@/components/catalog/StockBadge'
import AddToCartButton from '@/components/catalog/AddToCartButton'
import ProductCardPrice from '@/components/catalog/ProductCardPrice'
import GatedPrice from '@/components/catalog/GatedPrice'
import { CompareFromStorage, RemoveFromCompare } from '@/components/catalog/CompareControls'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Compare products',
  robots: { index: false },
}

const DESCRIPTION_MAX = 280

// Side-by-side comparison of up to four storefront products (lib/compare.ts).
// The ids come from the link, so it can be shared; hidden or inactive products
// are left out like anywhere else on the storefront. What's shown follows the
// same display settings and price rules as the product page.
export default async function ComparePage({ searchParams }: { searchParams: Promise<{ ids?: string | string[] }> }) {
  const { ids: idsParam } = await searchParams
  const ids = parseIdsParam(idsParam)

  let products: Product[] = []
  if (ids.length) {
    const { data } = await getAdminClient()
      .from('products')
      .select('*, category:categories!products_category_id_fkey(*)')
      .in('id', ids)
      .eq('is_active', true)
      .eq('manually_hidden', false)
    const byId = new Map(((data ?? []) as Product[]).map((p) => [p.id, p]))
    products = ids.map((id) => byId.get(id)).filter((p): p is Product => !!p)
  }

  const settings = await getDisplaySettings()
  const tiers = await getActivePriceTiers()
  const gated = settings.prices_require_tier
  const shown = products.map((p) => p.id)

  const cell = 'border-b border-gray-100 px-3 py-3 align-top text-sm text-gray-800'
  const rowHead = 'sticky left-0 z-10 border-b border-gray-100 bg-gray-50 px-3 py-3 text-left align-top text-xs font-semibold uppercase tracking-wide text-gray-600'
  const rows: { label: string; render: (p: Product) => React.ReactNode }[] = [
    ...(settings.show_price_detail
      ? [{
          label: 'Price',
          render: (p: Product) =>
            gated
              ? <GatedPrice productId={p.id} tiers={tiers} caseBreakSize={caseBreakSize(p.name)} />
              : <ProductCardPrice priceCents={p.price_cents} caseCents={p.case_price_cents} tiers={tiers} caseBreakSize={caseBreakSize(p.name)} />,
        }]
      : []),
    ...(settings.show_pack_info_detail
      ? [{ label: 'Pack', render: (p: Product) => stripCsSuffix(extractPackSpec(p.name)) || '—' }]
      : []),
    { label: 'Order by', render: (p: Product) => orderOptions(unitSizes(p.name)).join(', ') },
    ...(settings.show_stock_detail ? [{ label: 'Stock', render: (p: Product) => <StockBadge qty={p.stock_qty} /> }] : []),
    ...(settings.show_sku_barcode_detail ? [{ label: 'SKU', render: (p: Product) => <span className="font-mono text-xs">{p.sku}</span> }] : []),
    ...(settings.show_category_detail ? [{ label: 'Category', render: (p: Product) => p.category?.name ?? '—' }] : []),
    {
      label: 'Description',
      render: (p: Product) => {
        const d = stripCsSuffix(meaningfulDescription(p.description, p.name))
        if (!d) return '—'
        return d.length > DESCRIPTION_MAX ? `${d.slice(0, DESCRIPTION_MAX).trimEnd()}…` : d
      },
    },
  ]

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-4">
        <Link href="/" className="-my-2 inline-flex items-center gap-1.5 py-2 text-sm font-medium text-red-600 hover:text-red-700">
          ← Back to catalog
        </Link>
      </div>
      <h1 className="mb-1 text-2xl font-bold text-gray-900">Compare products</h1>
      <p className="mb-6 text-sm text-gray-600">Up to four products side by side. Add more with the Compare button on a product page.</p>

      {products.length === 0 ? (
        <CompareFromStorage openSaved={idsParam === undefined} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full min-w-[640px] table-fixed border-collapse">
            <caption className="sr-only">Product comparison</caption>
            <colgroup>
              <col className="w-28 sm:w-36" />
              {products.map((p) => <col key={p.id} />)}
            </colgroup>
            <thead>
              <tr>
                <td className="sticky left-0 z-10 border-b border-gray-100 bg-gray-50" />
                {products.map((p) => {
                  const name = stripCsSuffix(p.name)
                  return (
                    <th key={p.id} scope="col" className="border-b border-gray-100 px-3 py-3 text-left align-top font-normal">
                      <Link href={`/product/${p.id}`} className="group block">
                        <div className="mb-2 flex aspect-square w-full items-center justify-center overflow-clip rounded bg-gray-100">
                          {p.image_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={resolveCdnImage(p.image_url, 400) ?? undefined} alt="" className="h-full w-full object-contain p-2" loading="lazy" />
                          ) : (
                            <span className="text-xs text-gray-500">No Image</span>
                          )}
                        </div>
                        <span className="text-sm font-semibold leading-snug text-gray-900 group-hover:text-red-600">{name}</span>
                      </Link>
                      <div className="mt-1">
                        <RemoveFromCompare productId={p.id} name={name} shown={shown} />
                      </div>
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label}>
                  <th scope="row" className={rowHead}>{r.label}</th>
                  {products.map((p) => <td key={p.id} className={cell}>{r.render(p)}</td>)}
                </tr>
              ))}
              <tr>
                <th scope="row" className={rowHead}><span className="sr-only">Add to cart</span></th>
                {products.map((p) => (
                  <td key={p.id} className={cell}>
                    <AddToCartButton
                      product={{
                        productId: p.id,
                        sku: p.sku,
                        name: stripCsSuffix(p.name),
                        priceCents: gated ? 0 : p.price_cents,
                        caseCents: gated ? null : p.case_price_cents,
                        imageUrl: p.image_url,
                        stockQty: p.stock_qty,
                      }}
                      unitSizes={unitSizes(p.name)}
                      tiers={tiers}
                      gated={gated}
                    />
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      )}
      {ids.length > products.length && products.length > 0 && (
        <p className="mt-3 text-xs text-gray-600">
          {ids.length - products.length} product{ids.length - products.length === 1 ? ' is' : 's are'} no longer in the catalog and {ids.length - products.length === 1 ? 'was' : 'were'} left out.
        </p>
      )}
    </div>
  )
}
