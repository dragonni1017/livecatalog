import { Product } from '@/lib/types'
import ProductCard from './ProductCard'
import EmptyState from './EmptyState'

interface ProductGridProps {
  products: Product[]
  didYouMean?: { q: string; href: string } | null
}

export default function ProductGrid({ products, didYouMean }: ProductGridProps) {
  if (products.length === 0) {
    return <EmptyState didYouMean={didYouMean} />
  }

  return (
    <>
      {/* Card titles are h3s; this keeps heading levels in order after the page's h1. */}
      <h2 className="sr-only">Products</h2>
      <div className="grid grid-cols-2 gap-3 sm:gap-6 lg:grid-cols-3 xl:grid-cols-4">
      {products.map((product, i) => (
        // The first 4 are on screen at load on a phone (2 per row); lazy-loading
        // them delayed the page's main paint (perf check 2026-12-03).
        <ProductCard key={product.id} product={product} priority={i < 4} />
      ))}
      </div>
    </>
  )
}
