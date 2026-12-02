import Link from 'next/link'
import BulkVisibilityActions from '@/components/admin/BulkVisibilityActions'
import { getAdminClient } from '@/lib/supabase'
import { summarizeWaiting, type WaitingSummary } from '@/lib/order-age'
import { loadHiddenSearchDemand } from '@/lib/hidden-search-demand-load'
import { lastSeen, queueAge, type QueueAge } from '@/lib/queue-age'

export const dynamic = 'force-dynamic'

// How long a review queue has sat; red once a full work week has gone by untouched.
function AgeNote({ age }: { age: QueueAge | null }) {
  if (!age) return null
  return (
    <span className={age.stale ? 'font-semibold text-red-700' : 'text-amber-700'}>
      {' · '}
      {age.text}
    </span>
  )
}

export default async function AdminDashboard() {
  let qbPending = 0
  let creditPending = 0
  let stagedShipments = 0
  let certPending = 0
  let waiting: WaitingSummary | null = null
  let pricesToReview = 0
  let namesToReview = 0
  let pricesForErply = 0
  let hiddenSearched = { products: 0, searches: 0, last: null as string | null }
  let namesAge: QueueAge | null = null
  let descriptionsToReview = 0
  let descriptionsAge: QueueAge | null = null
  let caseCountsToReview = 0
  let caseCountsAge: QueueAge | null = null
  let pricesAge: QueueAge | null = null
  let qbChangesToReview = 0
  let qbChangesAge: QueueAge | null = null
  const nowIso = new Date().toISOString()
  try {
    const db = getAdminClient()

    // Held prices (0068) still waiting to be typed into Erply; each clears itself once Erply matches.
    const { data: heldRows, error: heldError } = await db
      .from('products')
      .select('id')
      .not('held_price_cents', 'is', null)
    if (!heldError) pricesForErply = heldRows?.length ?? 0

    // Name review queue (migration 0071). Errors (e.g. table not there yet) just hide the card.
    const { data: nameRows, error: nameError } = await db
      .from('name_review_items')
      .select('id, created_at')
      .eq('status', 'pending')
    if (!nameError) {
      namesToReview = nameRows?.length ?? 0
      namesAge = queueAge((nameRows ?? []).map((r) => r.created_at), nowIso)
    }

    // Description review queue (migration 0082). Errors (e.g. table not there yet) just hide the card.
    const { data: descRows, error: descError } = await db
      .from('description_review_items')
      .select('id, created_at')
      .eq('status', 'pending')
    if (!descError) {
      descriptionsToReview = descRows?.length ?? 0
      descriptionsAge = queueAge((descRows ?? []).map((r) => r.created_at), nowIso)
    }

    // Case-count review queue (migration 0072). Errors (e.g. table not there yet) just hide the card.
    const { data: caseRows, error: caseError } = await db
      .from('case_count_review_items')
      .select('id, created_at')
      .eq('status', 'pending')
    if (!caseError) {
      caseCountsToReview = caseRows?.length ?? 0
      caseCountsAge = queueAge((caseRows ?? []).map((r) => r.created_at), nowIso)
    }

    // Hidden products customers searched for by exact SKU/barcode (null on error hides the card).
    const demand = await loadHiddenSearchDemand(db)
    if (demand) {
      hiddenSearched = {
        products: demand.length,
        searches: demand.reduce((n, r) => n + r.times, 0),
        last: lastSeen(demand.map((r) => r.lastSearched), nowIso),
      }
    }

    // Price review queue (migration 0070). Errors (e.g. table not there yet) just hide the card.
    const { data: reviewRows, error: reviewError } = await db
      .from('price_review_items')
      .select('id, created_at')
      .eq('status', 'pending')
    if (!reviewError) {
      pricesToReview = reviewRows?.length ?? 0
      pricesAge = queueAge((reviewRows ?? []).map((r) => r.created_at), nowIso)
    }

    // QuickBooks changes queue (migration 0085). Errors just hide the card.
    const { data: qbRows, error: qbError } = await db
      .from('qb_change_review_items')
      .select('id, detected_at')
      .eq('status', 'pending')
    if (!qbError) {
      qbChangesToReview = qbRows?.length ?? 0
      qbChangesAge = queueAge((qbRows ?? []).map((r) => r.detected_at), nowIso)
    }


    // Quote requests still waiting for a first response (order follow-up part 3).
    const { data: waitingRows, error: waitingError } = await db
      .from('order_requests')
      .select('status, dismissed_at, created_at, subtotal_cents')
      .eq('status', 'new')
      .is('dismissed_at', null)
    if (!waitingError) waiting = summarizeWaiting(waitingRows ?? [], new Date().toISOString())

    const { count } = await db
      .from('order_requests')
      .select('id', { count: 'exact', head: true })
      .eq('entered_in_qb', false)
      .neq('status', 'lost')
      // Dismissed test/duplicate/spam requests (migration 0069) never go to QB.
      .is('dismissed_at', null)
    qbPending = count ?? 0

    // Not head:true — a HEAD response has no body for supabase-js to read an
    // error out of, so a failure would come back as a silent null count.
    const { data: creditRows } = await db
      .from('credit_applications')
      .select('id')
      .eq('status', 'pending')
    creditPending = creditRows?.length ?? 0

    const { data: certRows } = await db
      .from('resale_certificates')
      .select('id')
      .eq('status', 'pending')
      .is('replaced_at', null)
    certPending = certRows?.length ?? 0

    const { data: stagedRows } = await db
      .from('shipments')
      .select('id')
      .eq('status', 'staged')
    stagedShipments = stagedRows?.length ?? 0
  } catch {
    // non-fatal — dashboard still renders without the count
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-3xl mx-auto px-4 py-10">
        {/* Header */}
        <div className="flex items-center justify-between mb-8">
          <h1 className="text-2xl font-bold text-gray-900">Admin Dashboard</h1>
          <div className="flex items-center gap-4">
            {/* Storefront with hidden/inactive products too, for admins only:
                lib/admin-catalog-view.ts. A plain <a>: it's a route handler
                that sets a cookie and redirects, not a page to prefetch. */}
            <a
              href="/admin/api/storefront-view?from=/"
              className="text-sm font-medium text-red-600 hover:text-red-700 transition-colors"
            >
              View store with all products
            </a>
            <a
              href="/api/admin/auth?action=logout"
              className="text-sm text-gray-500 hover:text-gray-700 transition-colors"
            >
              Sign out
            </a>
          </div>
        </div>

        {/* Workflow note */}
        <div className="mb-6 rounded-lg bg-blue-50 border border-blue-200 px-4 py-3 text-sm text-blue-700">
          Export your product list from QuickBooks, then upload it here to update the catalog.
        </div>

        {/* Action cards */}
        <div className="grid gap-4">
          <Link
            href="/admin/waiting"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Waiting on people
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Every queue on one page: who it&apos;s for and how long it has waited. One link to send.
              </p>
            </div>
            <svg className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>
          <Link
            href="/admin/catalog-health"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Catalog health
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Prices, photos, last night&apos;s sync, email setup and searches that found nothing, checked in one place.
              </p>
            </div>
            <svg className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>
          <Link
            href="/admin/guide"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                How to use the admin
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                One page for the owner and staff: each screen, who it&apos;s for, and the clicks it takes. Printable.
              </p>
            </div>
            <svg className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>
          {pricesToReview > 0 && (
            <Link
              href="/admin/price-review"
              className="flex items-center justify-between rounded-xl bg-amber-50 border border-amber-200 px-6 py-5 shadow-sm hover:border-amber-400 hover:shadow-md transition-all group"
            >
              <div>
                <h2 className="text-base font-semibold text-amber-900">Price review</h2>
                <p className="text-sm text-amber-800 mt-0.5">
                  {pricesToReview} price{pricesToReview === 1 ? '' : 's'} to decide, each with a suggestion
                  <AgeNote age={pricesAge} />
                </p>
              </div>
              <svg className="w-5 h-5 text-amber-400 group-hover:text-amber-600 transition-colors flex-shrink-0 ml-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </Link>
          )}
          {qbChangesToReview > 0 && (
            <Link
              href="/admin/quickbooks-changes"
              className="flex items-center justify-between rounded-xl bg-amber-50 border border-amber-200 px-6 py-5 shadow-sm hover:border-amber-400 hover:shadow-md transition-all group"
            >
              <div>
                <h2 className="text-base font-semibold text-amber-900">QuickBooks changes</h2>
                <p className="text-sm text-amber-800 mt-0.5">
                  {qbChangesToReview} change{qbChangesToReview === 1 ? '' : 's'} from QuickBooks to review
                  <AgeNote age={qbChangesAge} />
                </p>
              </div>
              <svg className="w-5 h-5 text-amber-400 group-hover:text-amber-600 transition-colors flex-shrink-0 ml-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </Link>
          )}
          {pricesForErply > 0 && (
            <Link
              href="/admin/price-review"
              className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
            >
              <div>
                <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                  Prices to enter in Erply
                </h2>
                <p className="text-sm text-gray-500 mt-0.5">
                  {pricesForErply} price{pricesForErply === 1 ? '' : 's'} set on the website but not yet in Erply. Each clears itself once Erply matches. Download the list on Price Review.
                </p>
              </div>
              <svg className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </Link>
          )}
          {hiddenSearched.products > 0 && (
            <Link
              href="/admin/zero-results#hidden"
              className="flex items-center justify-between rounded-xl bg-amber-50 border border-amber-200 px-6 py-5 shadow-sm hover:border-amber-400 hover:shadow-md transition-all group"
            >
              <div>
                <h2 className="text-base font-semibold text-amber-900">Hidden products customers searched for</h2>
                <p className="text-sm text-amber-800 mt-0.5">
                  {hiddenSearched.products} hidden product{hiddenSearched.products === 1 ? '' : 's'} searched by SKU{' '}
                  {hiddenSearched.searches} time{hiddenSearched.searches === 1 ? '' : 's'}, most searched first
                  {hiddenSearched.last && <span className="text-amber-700"> · last searched {hiddenSearched.last}</span>}
                </p>
              </div>
              <svg className="w-5 h-5 text-amber-400 group-hover:text-amber-600 transition-colors flex-shrink-0 ml-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </Link>
          )}
          {caseCountsToReview > 0 && (
            <Link
              href="/admin/case-count-review"
              className="flex items-center justify-between rounded-xl bg-amber-50 border border-amber-200 px-6 py-5 shadow-sm hover:border-amber-400 hover:shadow-md transition-all group"
            >
              <div>
                <h2 className="text-base font-semibold text-amber-900">Case-count review</h2>
                <p className="text-sm text-amber-800 mt-0.5">
                  {caseCountsToReview} case count{caseCountsToReview === 1 ? '' : 's'} that disagree with a shipment or QuickBooks
                  <AgeNote age={caseCountsAge} />
                </p>
              </div>
              <svg className="w-5 h-5 text-amber-400 group-hover:text-amber-600 transition-colors flex-shrink-0 ml-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </Link>
          )}
          <Link
            href="/admin/owner-questions"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">Owner questions</h2>
              <p className="text-sm text-gray-500 mt-0.5">
                QuickBooks fixes, pack layouts and name or photo questions, answered here instead of in a spreadsheet
              </p>
            </div>
            <svg className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>
          <Link
            href="/admin/show-review"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">Show these?</h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Hidden products with a photo, price, category and description: Show or Keep hidden, one card each
              </p>
            </div>
            <svg className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>
          {namesToReview > 0 && (
            <Link
              href="/admin/name-review"
              className="flex items-center justify-between rounded-xl bg-amber-50 border border-amber-200 px-6 py-5 shadow-sm hover:border-amber-400 hover:shadow-md transition-all group"
            >
              <div>
                <h2 className="text-base font-semibold text-amber-900">Name review</h2>
                <p className="text-sm text-amber-800 mt-0.5">
                  {namesToReview} suggested rename{namesToReview === 1 ? '' : 's'} to decide
                  <AgeNote age={namesAge} />
                </p>
              </div>
              <svg className="w-5 h-5 text-amber-400 group-hover:text-amber-600 transition-colors flex-shrink-0 ml-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </Link>
          )}
          {descriptionsToReview > 0 && (
            <Link
              href="/admin/description-review"
              className="flex items-center justify-between rounded-xl bg-amber-50 border border-amber-200 px-6 py-5 shadow-sm hover:border-amber-400 hover:shadow-md transition-all group"
            >
              <div>
                <h2 className="text-base font-semibold text-amber-900">Description review</h2>
                <p className="text-sm text-amber-800 mt-0.5">
                  {descriptionsToReview} description{descriptionsToReview === 1 ? '' : 's'} written from photos to check
                  <AgeNote age={descriptionsAge} />
                </p>
              </div>
              <svg className="w-5 h-5 text-amber-400 group-hover:text-amber-600 transition-colors flex-shrink-0 ml-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </Link>
          )}
          {waiting && waiting.count > 0 && (
            <Link
              href="/admin/orders?view=followup"
              className="flex items-center justify-between rounded-xl bg-red-50 border border-red-200 px-6 py-5 shadow-sm hover:border-red-400 hover:shadow-md transition-all group"
            >
              <div>
                <h2 className="text-base font-semibold text-red-800">Needs follow-up</h2>
                <p className="text-sm text-red-700 mt-0.5">
                  {waiting.count} waiting · oldest {waiting.oldestCalendarDays} day{waiting.oldestCalendarDays === 1 ? '' : 's'} ·{' '}
                  {'$' + (waiting.totalCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </p>
              </div>
              <svg className="w-5 h-5 text-red-400 group-hover:text-red-600 transition-colors flex-shrink-0 ml-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </Link>
          )}

          <Link
            href="/admin/import"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Import Products from Excel
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Drag and drop an .xlsx file to update the product catalog
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/orders"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Order Requests
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Review incoming quote requests and update their status
              </p>
              {qbPending > 0 && (
                <p className="mt-1.5 text-xs font-medium text-amber-700">
                  {qbPending} order{qbPending !== 1 ? 's' : ''} not yet entered in QB
                </p>
              )}
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/customers"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Customer Profiles
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Manage buyer discount rates — informational reference for QuickBooks entry
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/users"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Registered Users
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Buyers who created an account — sign-up date, last login, and order history
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/new-products"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                New products
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Paste SKUs (and barcodes) to add products that didn&apos;t come on a container list
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/receiving"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Receiving
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Upload a supplier packing list and register an arriving shipment as stock
              </p>
              {stagedShipments > 0 && (
                <p className="mt-1.5 text-xs font-medium text-amber-700">
                  {stagedShipments} shipment{stagedShipments !== 1 ? 's' : ''} staged, not yet applied
                </p>
              )}
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/credit-applications"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Net-Terms Applications
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Approve or decline buyer applications for net-30 / net-60 payment terms
              </p>
              {creditPending > 0 && (
                <p className="mt-1.5 text-xs font-medium text-amber-700">
                  {creditPending} application{creditPending !== 1 ? 's' : ''} awaiting review
                </p>
              )}
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/resale-certificates"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Resale Certificates
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                View and verify the resale / tax-exempt certificates customers upload
              </p>
              {certPending > 0 && (
                <p className="mt-1.5 text-xs font-medium text-amber-700">
                  {certPending} certificate{certPending !== 1 ? 's' : ''} awaiting review
                </p>
              )}
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/price-list"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Printable Price List
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Generate a print/PDF price sheet by category to send to reps and customers
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/promotions"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Promotions
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Promo codes buyers enter in the cart: percent off, dates, scope, minimum order, usage cap
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/sales-tax"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Sales tax
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Estimated tax rate per ship-to state; QuickBooks still charges the real tax on the invoice
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/collections"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Collections
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Curated and seasonal product groups with their own catalog page and menu entry
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/line-card"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Photo Line Card
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Build a print/PDF photo grid of chosen categories or SKUs for reps and trade shows
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/products"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Products &amp; Stock
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Show/hide products, edit details, and adjust stock quantities manually
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/measurements"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Carton Measurements
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Master-carton size and weight in inches and pounds, for warehouse bin capacity
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/cleanup"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Catalog Cleanup
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Products still missing a photo, a standard name, a category or a description
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/photo-shot-list"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Photo shot list
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Printable list of in-stock products to photograph, most worth shooting first
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/bins"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Bin Capacity
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Bin dimensions and weight limits, which Erply has no field for
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/display-settings"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Display Settings
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Show/hide stock, SKU/barcode, category, and pack info on the storefront
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/imports"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Import History
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                See what each Excel import changed (new, updated, deactivated)
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/sync"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Erply Sync
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Preview and run an Erply product/stock sync on demand
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/analytics"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Analytics
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Most-viewed products and top search terms (last 30 days)
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/zero-results"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Zero-Result Searches
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Search terms that returned no products — catalog gaps or typos
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/reps"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Rep Performance
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Orders, revenue, and conversion rates by rep link
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/audit-log"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Audit Log
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                History of admin actions — stock adjustments and order status changes
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <div className="rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm">
            <h2 className="text-base font-semibold text-gray-900">Product Visibility</h2>
            <p className="text-sm text-gray-500 mt-0.5 mb-4">
              Hide every product that has no image. To show products again, unhide them one at a time in
              Products, or use Ready to show under Cleanup for products hidden only for want of a price.
            </p>
            <BulkVisibilityActions />
          </div>

          <Link
            href="/admin/accounts"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                Accounts
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Add, edit, or remove /admin and /rep login accounts
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/2fa-setup"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                2FA Setup
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Configure two-factor authentication for the admin login
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>

          <Link
            href="/admin/quickbooks"
            className="flex items-center justify-between rounded-xl bg-white border border-gray-200 px-6 py-5 shadow-sm hover:border-red-300 hover:shadow-md transition-all group"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900 group-hover:text-red-600 transition-colors">
                QuickBooks Setup
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                Connect QuickBooks Web Connector to auto-sync converted orders
              </p>
            </div>
            <svg
              className="w-5 h-5 text-gray-400 group-hover:text-red-500 transition-colors flex-shrink-0 ml-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </Link>
        </div>

        {/* Status note */}
        <p className="mt-6 text-xs text-gray-400">
          Last import: data stored in Supabase
        </p>
      </div>
    </div>
  )
}
