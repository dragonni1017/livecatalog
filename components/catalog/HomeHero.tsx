import Link from 'next/link'

// Homepage banner and "why order from us" row (docs/DESIGN-BRIEF.md, homepage
// hero / trust signals), shown on the plain landing view only. Every claim is
// one the site already makes elsewhere: the product count is live, units come
// from lib/order-units.ts, net terms from /credit-application, addresses and
// phone from the footer. Years in business or customer counts would need real
// figures from the owner, so they aren't here. Compact on phones (heading,
// buttons, four short reasons) so products still show on the first screen.
const PHONE = '626-552-4120'

export default function HomeHero({ productCount }: { productCount: number }) {
  const points = [
    { title: `${productCount.toLocaleString('en-US')} products`, note: 'in the catalog now' },
    { title: 'Piece, pack or case', note: 'order the quantity your store needs' },
    { title: 'Net terms', note: 'for approved accounts' },
    { title: 'Vernon, CA warehouse', note: 'and a store in Los Angeles' },
  ]
  return (
    <section aria-labelledby="home-hero-h" className="mb-6 overflow-hidden rounded-2xl border border-red-100 bg-gradient-to-br from-red-50 via-white to-white">
      <div className="px-4 py-4 sm:px-7 sm:py-6">
        <p className="text-xs font-semibold uppercase tracking-wider text-red-700">Wholesale for stores and resellers</p>
        <h2 id="home-hero-h" className="mt-1 text-lg font-bold leading-snug text-gray-900 sm:text-2xl">Everything for your shelves, from one catalog</h2>
        <p className="mt-2 hidden max-w-2xl text-sm text-gray-700 sm:block">
          Send a quote request with what you need. Our team confirms pricing and stock, then invoices you. No payment is taken online.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2 sm:mt-4 sm:gap-3">
          <Link href="/new-arrivals" className="rounded-lg bg-red-600 px-3 py-2 text-sm font-semibold text-white hover:bg-red-700 sm:px-4">
            See new arrivals
          </Link>
          <Link href="/credit-application" className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 sm:px-4">
            Apply for net terms
          </Link>
          <a href={`tel:${PHONE.replace(/-/g, '')}`} className="py-1 text-sm font-medium text-gray-700 underline hover:text-red-700">
            Questions? Call {PHONE}
          </a>
        </div>
      </div>
      <ul aria-label="Why order from L&Y USA" className="grid grid-cols-2 border-t border-red-100 bg-white/70 lg:grid-cols-4">
        {points.map((p, i) => (
          <li key={p.title} className={`px-4 py-2 sm:px-7 sm:py-3 ${i % 2 ? 'border-l border-red-100' : ''} ${i >= 2 ? 'border-t border-red-100 lg:border-t-0' : ''} ${i === 2 ? 'lg:border-l' : ''}`}>
            <p className="text-sm font-semibold text-gray-900">{p.title}</p>
            <p className="hidden text-xs text-gray-600 sm:block">{p.note}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}
