import { Suspense } from 'react'
import Link from 'next/link'
import SearchInput from '@/components/catalog/SearchInput'
import CartIndicator from '@/components/catalog/CartIndicator'
import MobileQuoteBar from '@/components/catalog/MobileQuoteBar'
import FavoritesLink from '@/components/catalog/FavoritesLink'
import AccountNav from '@/components/catalog/AccountNav'
import TierSwitcher from '@/components/catalog/TierSwitcher'
import Footer from '@/components/catalog/Footer'
import { FavoritesProvider } from '@/lib/favorites-context'
import { getActivePriceTiers } from '@/lib/rep-tier'
import { showAllProducts } from '@/lib/admin-catalog-view'
import AdminViewBar from '@/components/catalog/AdminViewBar'
import { getDisplaySettings } from '@/lib/display-settings'
import { PriceGateProvider } from '@/lib/price-gate-context'
import { StaffStockProvider } from '@/components/catalog/StaffStock'
import { stockHiddenFromCustomers } from '@/lib/stock-visibility'

// Fetching tiers here (a plain DB read, no cookies()/headers()) is safe for
// ISR/static rendering — TierSwitcher decides client-side whether to show
// itself at all, so this layout never needs to know if the visitor is a rep.
export default async function CatalogLayout({ children }: { children: React.ReactNode }) {
  const [tiers, adminView, settings] = await Promise.all([getActivePriceTiers(), showAllProducts(), getDisplaySettings()])

  return (
    <PriceGateProvider gated={settings.prices_require_tier}>
    {/* Reps and admins get stock separately while it's hidden from customers. */}
    <StaffStockProvider active={stockHiddenFromCustomers(settings)}>
    <FavoritesProvider>
    <div className="min-h-screen bg-gray-50">
      {/* Sticky top nav */}
      <header className="sticky top-0 z-10 border-b border-gray-200 bg-white shadow-sm print:hidden">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap sm:gap-6 sm:px-6 lg:px-8">
          {/* L&Y USA logo */}
          <Link href="/" className="group shrink-0">
            <div className="flex h-10 w-10 flex-col items-center justify-center border-2 border-gray-900 leading-none transition-colors group-hover:border-red-600">
              <span
                className="font-black tracking-tighter text-gray-900 transition-colors group-hover:text-red-600"
                style={{ fontSize: '10px', letterSpacing: '-0.5px' }}
              >
                L &amp; Y
              </span>
              <span
                className="font-bold text-gray-900 transition-colors group-hover:text-red-600"
                style={{ fontSize: '9px' }}
              >
                USA
              </span>
            </div>
          </Link>

          {/* Brand name */}
          <Link href="/" className="hidden shrink-0 sm:block">
            <span className="text-base font-bold tracking-wide text-gray-900 transition-colors hover:text-red-600">
              L &amp; Y USA
            </span>
            <span className="ml-2 text-xs font-medium uppercase tracking-widest text-gray-500">
              Product Catalog 2026
            </span>
          </Link>

          {/* Center: search */}
          <div className="flex min-w-0 flex-1 justify-center">
            <Suspense fallback={
              <div className="w-full max-w-sm">
                <input
                  type="search"
                  disabled
                  aria-label="Search products by name or SKU"
                  placeholder="Search..."
                  className="block w-full rounded-md border border-gray-300 bg-gray-50 py-2 pl-9 pr-3 text-sm text-gray-500"
                />
              </div>
            }>
              <SearchInput />
            </Suspense>
          </div>

          {/* Right side: contact + saved + quick order + cart */}
          <div className="flex shrink-0 items-center gap-2 sm:gap-4">
            <div className="hidden text-right lg:block">
              <p className="text-xs font-medium text-gray-900">626-552-4120</p>
              <p className="text-xs text-gray-500">www.ly-usa.com</p>
            </div>
            <div className="hidden sm:block"><TierSwitcher tiers={tiers} /></div>
            <FavoritesLink />
            <Link
              href="/quick-order"
              className="hidden text-xs font-medium text-gray-600 hover:text-red-600 sm:block"
            >
              Quick&nbsp;Order
            </Link>
            <AccountNav />
            <CartIndicator />
          </div>
          {/* Phones: the tier switcher on its own row (empty, so hidden, for most visitors). */}
          <div className="order-last basis-full empty:hidden sm:hidden"><TierSwitcher tiers={tiers} /></div>
        </div>
      </header>

      {adminView && (
        <Suspense fallback={null}>
          <AdminViewBar />
        </Suspense>
      )}

      {/* Main content */}
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        {children}
      </main>

      <Footer />
      <MobileQuoteBar />
    </div>
    </FavoritesProvider>
    </StaffStockProvider>
    </PriceGateProvider>
  )
}
