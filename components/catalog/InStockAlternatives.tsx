import Image from 'next/image'
import Link from 'next/link'
import { resolveCdnImage } from '@/lib/image'
import { stripCsSuffix } from '@/lib/pack'
import type { Product } from '@/lib/types'

/** Sold-out product page: in-stock products close to it (lib/related-products.ts rankAlternatives). */
export default function InStockAlternatives({ products }: { products: Product[] }) {
  return (
    <section aria-labelledby="alternatives-h" className="rounded-lg border border-gray-200 bg-white p-3">
      <h2 id="alternatives-h" className="text-sm font-semibold text-gray-900">In stock and similar</h2>
      <ul className="mt-2 divide-y divide-gray-100">
        {products.map((p) => {
          const src = resolveCdnImage(p.image_url, 96)
          const name = stripCsSuffix(p.name)
          return (
            <li key={p.id}>
              <Link href={`/product/${p.id}`} className="group flex items-center gap-3 py-2">
                <span className="h-12 w-12 shrink-0 overflow-hidden rounded bg-gray-100">
                  {src && <Image src={src} alt="" width={48} height={48} className="h-full w-full object-cover" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-gray-900 group-hover:text-red-700 group-hover:underline">{name}</span>
                  <span className="block text-xs text-green-700">In stock · <span className="font-mono text-gray-500">{p.sku}</span></span>
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
