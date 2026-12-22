import Link from 'next/link'
import BulkVisibilityActions from '@/components/admin/BulkVisibilityActions'
import { countWaitingAccounts } from '@/lib/account-approvals-load'
import { getAdminClient } from '@/lib/supabase'
import { loadDbUsage, mb, type DbUsage } from '@/lib/db-usage'
import { summarizeWaiting, type WaitingSummary } from '@/lib/order-age'
import { loadHiddenSearchDemand } from '@/lib/hidden-search-demand-load'
import { lastSeen, queueAge, type QueueAge } from '@/lib/queue-age'
import { jobHealth, loadJobHealthInputs, type JobHealth } from '@/lib/job-health'
import { loadSetupInputs, setupSteps, type SetupStep } from '@/lib/setup-steps'
import { countRecentUnresolved } from '@/lib/error-log-db'
import { waitingIds } from '@/lib/manager-approval'
import type { Metadata } from 'next'

// The layout's "%s · Admin" template only applies to pages below it, not this one.
export const metadata: Metadata = { title: { absolute: 'Dashboard · Admin' } }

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
  // Stock counting (docs/STOCK-COUNT-PLAN.md): counts waiting to apply, products on placeholder stock.
  let countsToApply = 0
  let fakeStock: number | null = null
  let certPending = 0
  let returnsWaiting = 0
  let accountsWaiting = 0
  let returnsNeedCredit = 0
  let serverErrors = 0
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
  let jobs: JobHealth[] = []
  let steps: SetupStep[] = []
  let emailFailed = 0
  let emailFallback = 0
  let dbUsage: DbUsage | null = null
  let repCodeClaims = 0
  let managerWaiting = 0
  const nowIso = new Date().toISOString()
  try {
    const db = getAdminClient()
    // Database size vs the Supabase plan (migration 0106); null before it's applied.
    dbUsage = await loadDbUsage(db)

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

    // Return requests (migration 0091). Missing table = 0, no error.
    const { data: returnRows } = await db
      .from('return_requests')
      .select('status, credit_issued_at')
      .in('status', ['requested', 'approved'])
      .is('credit_issued_at', null)
    returnsWaiting = (returnRows ?? []).filter((r) => r.status === 'requested').length
    returnsNeedCredit = (returnRows ?? []).filter((r) => r.status === 'approved').length

    // Sign-ups with no customer profile: they see no prices while
    // "prices only for approved customers" is on (lib/account-approvals.ts).
    accountsWaiting = await countWaitingAccounts(db).catch(() => 0)

    // Reps saying a QuickBooks Rep code is theirs, waiting on the office (migration 0109). Missing table = 0.
    const { data: claimRows } = await db.from('rep_code_answers').select('code').eq('answer', 'yes').is('decision', null).limit(500)
    repCodeClaims = new Set((claimRows ?? []).map((r: { code: string }) => r.code)).size

    // Rep custom prices waiting for approval (migration 0112). Before 0112: 0.
    managerWaiting = (await waitingIds(db)).length

    // Background jobs: when each last ran and whether it worked (lib/job-health.ts).
    jobs = jobHealth(await loadJobHealthInputs(db))

    // Server errors (migration 0096, lib/error-log.ts). Missing table = 0.
    serverErrors = await countRecentUnresolved(db)
    // One-off steps only a person can do; each clears itself (lib/setup-steps.ts).
    steps = setupSteps(await loadSetupInputs(db))

    // Email sends that failed or needed the From fallback in the last 7 days (0087, lib/email.ts).
    const { data: emailRows } = await db
      .from('email_log')
      .select('status')
      .in('status', ['failed', 'sent_fallback'])
      .gte('sent_at', new Date(Date.now() - 7 * 86_400_000).toISOString())
    emailFailed = (emailRows ?? []).filter((r) => r.status === 'failed').length
    emailFallback = (emailRows ?? []).length - emailFailed

    const { data: stagedRows } = await db
      .from('shipments')
      .select('id')
      .eq('status', 'staged')
    stagedShipments = stagedRows?.length ?? 0

    const { data: submittedCounts } = await db.from('stock_counts').select('id').eq('status', 'submitted')
    countsToApply = submittedCounts?.length ?? 0
    // Not a HEAD count: that hides errors (CLAUDE.md). Products never counted
    // still on Erply's fake test stock.
    // Placeholder stock: 1000, 999, 0 or blank (lib/reorder.ts PLACEHOLDER_STOCK). A product counted at
    // a real 0 is included here; /admin/count has the exact never-counted number.
    const { count: fake, error: fakeErr } = await db.from('products').select('id', { count: 'exact' }).eq('is_active', true).or('stock_qty.in.(1000,999,0),stock_qty.is.null').limit(1)
    fakeStock = fakeErr ? null : fake
  } catch {
    // non-fatal — dashboard still renders without the count
  }


  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
  const money = (cents: number) => '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  // Queues with something waiting (each hidden when empty), then the ones
  // without a count. Most urgent first: customers, then catalog decisions.
  const todo: TileProps[] = [
    ...(waiting && waiting.count > 0
      ? [{ href: '/admin/orders?view=followup', title: 'Needs follow-up', tone: 'red' as const, note: `${waiting.count} waiting · oldest ${plural(waiting.oldestCalendarDays, 'day')} · ${money(waiting.totalCents)}` }]
      : []),
    ...(managerWaiting > 0 ? [{ href: '/admin/orders?view=manager', title: 'Custom prices to approve', tone: 'amber' as const, note: `${plural(managerWaiting, 'rep order')} held until the prices are approved` }] : []),
    ...(qbPending > 0 ? [{ href: '/admin/orders', title: 'Orders not in QuickBooks', tone: 'amber' as const, note: `${plural(qbPending, 'order')} not yet entered in QB` }] : []),
    ...(accountsWaiting > 0 ? [{ href: '/admin/approvals', title: 'New accounts waiting for approval', tone: 'amber' as const, note: `${plural(accountsWaiting, 'sign-up')} with no price tier yet` }] : []),
    ...(repCodeClaims > 0 ? [{ href: '/admin/customer-reps', title: 'Reps named their Rep codes', tone: 'amber' as const, note: `${plural(repCodeClaims, 'code')} to approve or decline; their customers follow` }] : []),
    ...(returnsWaiting > 0 ? [{ href: '/admin/returns', title: 'Return requests', tone: 'amber' as const, note: `${plural(returnsWaiting, 'return')} waiting for a decision` }] : []),
    ...(returnsNeedCredit > 0 ? [{ href: '/admin/returns', title: 'Returns to credit', tone: 'amber' as const, note: `${plural(returnsNeedCredit, 'approved return')} without a QuickBooks credit yet` }] : []),
    ...(creditPending > 0 ? [{ href: '/admin/credit-applications', title: 'Net-terms applications', tone: 'amber' as const, note: `${plural(creditPending, 'application')} awaiting review` }] : []),
    ...(emailFailed > 0
      ? [{ href: '/admin/emails', title: 'Emails not sent', tone: 'red' as const, note: `${plural(emailFailed, 'email')} failed in the last 7 days` }]
      : emailFallback > 0
        ? [{ href: '/admin/emails', title: 'Email sender refused', tone: 'amber' as const, note: `${plural(emailFallback, 'email')} sent from the mailbox instead: fix SALES_ALERT_FROM` }]
        : []),
    ...(dbUsage && dbUsage.level !== 'ok'
      ? [{ href: '/admin/database', title: 'Database nearly full', tone: (dbUsage.level === 'full' ? 'red' : 'amber') as 'red' | 'amber', note: `${mb(dbUsage.databaseBytes)} of ${mb(dbUsage.limitBytes)} (${dbUsage.percent}%) on the Supabase plan` }]
      : []),
    ...(serverErrors > 0 ? [{ href: '/admin/errors', title: 'Server errors', tone: 'red' as const, note: `${plural(serverErrors, 'unresolved error')} in the last 24 hours` }] : []),
    ...(certPending > 0 ? [{ href: '/admin/resale-certificates', title: 'Resale certificates', tone: 'amber' as const, note: `${plural(certPending, 'certificate')} awaiting review` }] : []),
    ...(qbChangesToReview > 0 ? [{ href: '/admin/quickbooks-changes', title: 'QuickBooks changes', tone: 'amber' as const, note: `${plural(qbChangesToReview, 'change')} from QuickBooks to review`, age: qbChangesAge }] : []),
    ...(pricesToReview > 0 ? [{ href: '/admin/price-review', title: 'Price review', tone: 'amber' as const, note: `${plural(pricesToReview, 'price')} to decide, each with a suggestion`, age: pricesAge }] : []),
    ...(stagedShipments > 0 ? [{ href: '/admin/receiving', title: 'Receiving', tone: 'amber' as const, note: `${plural(stagedShipments, 'shipment')} staged, not yet applied` }] : []),
    ...(countsToApply > 0 ? [{ href: '/admin/count', title: 'Stock counts to apply', tone: 'amber' as const, note: `${plural(countsToApply, 'count')} submitted, waiting for review and Apply` }] : []),
  ]

  // Catalog review queues, grouped into one "Catalog reviews" tile with a
  // line (count + link) per queue that has something waiting (2026-12-10).
  const reviews: { href: string; label: string; age?: QueueAge | null }[] = [
    ...(descriptionsToReview > 0 ? [{ href: '/admin/description-review', label: `${plural(descriptionsToReview, 'description')} written from photos to check`, age: descriptionsAge }] : []),
    ...(namesToReview > 0 ? [{ href: '/admin/name-review', label: `${plural(namesToReview, 'suggested rename')} to decide`, age: namesAge }] : []),
    ...(caseCountsToReview > 0 ? [{ href: '/admin/case-count-review', label: `${plural(caseCountsToReview, 'case count')} that disagree with a shipment or QuickBooks`, age: caseCountsAge }] : []),
    ...(hiddenSearched.products > 0 ? [{ href: '/admin/zero-results#hidden', label: `${plural(hiddenSearched.products, 'hidden product')} customers searched for by SKU` }] : []),
    ...(pricesForErply > 0 ? [{ href: '/admin/price-review', label: `${plural(pricesForErply, 'price')} set on the website, not yet in Erply` }] : []),
  ]

  // The pages used most, as big tiles (2026-12-10, chosen with the user).
  // Everything else is one click away under "More tools", so nothing is lost.
  const everyday: TileProps[] = [
    { href: '/admin/orders', title: 'Order requests', note: 'Incoming quote requests and their status' },
    { href: '/admin/customers', title: 'Customer profiles', note: 'Buyer price tiers and discounts' },
    { href: '/admin/approvals', title: 'Account approvals', note: 'New sign-ups waiting for a price tier' },
    { href: '/admin/products', title: 'Products & stock', note: 'Show/hide, edit details, adjust stock' },
    { href: '/admin/new-products', title: 'New products', note: 'Add products by SKU, priced from QuickBooks' },
    { href: '/admin/receiving', title: 'Receiving', note: 'Register an arriving container as stock' },
    { href: '/admin/count', title: 'Stock count', note: fakeStock ? `${fakeStock.toLocaleString()} products on placeholder stock (1000, 999 or 0): count a bin or category` : 'Count a bin or category with the scanner' },
    { href: '/admin/price-review', title: 'Price review', note: 'Decide suggested prices' },
    { href: '/admin/quickbooks', title: 'QuickBooks setup', note: 'Web Connector, item list, order sync' },
    { href: '/admin/sync', title: 'Erply sync', note: 'Sync runs and WordPress show/hide runs' },
    { href: '/admin/rep-activity', title: 'Rep activity', note: 'Per rep: customers, sales, calls, due to reorder' },
  ]

  const more: { title: string; links: { href: string; title: string }[] }[] = [
    {
      title: 'Customers',
      links: [
        { href: '/admin/customer-reps', title: 'Customer sales reps' },
        { href: '/admin/customer-info', title: 'Customer info from reps' },
        { href: '/admin/saved-orders', title: 'Saved orders' },
        { href: '/admin/users', title: 'Registered users' },
        { href: '/admin/credit-applications', title: 'Net-terms applications' },
        { href: '/admin/resale-certificates', title: 'Resale certificates' },
        { href: '/admin/returns', title: 'Returns' },
        { href: '/admin/newsletter', title: 'Newsletter signups' },
      ],
    },
    {
      title: 'Reps & sales',
      links: [
        { href: '/admin/reps', title: 'Rep performance' },
        { href: '/admin/gone-quiet', title: 'Customers gone quiet' },
        { href: '/admin/call-results', title: 'Calls that worked' },
        { href: '/admin/analytics', title: 'Analytics' },
        { href: '/admin/zero-results', title: 'Zero-result searches' },
      ],
    },
    {
      title: 'Catalog',
      links: [
        { href: '/admin/cleanup', title: 'Catalog cleanup' },
        { href: '/admin/show-review', title: 'Show these?' },
        { href: '/admin/duplicates', title: 'Possible duplicates' },
        { href: '/admin/photo-shot-list', title: 'Photo shot list' },
        { href: '/admin/reorder', title: 'Reorder' },
        { href: '/admin/purchase-orders', title: 'Purchase orders' },
        { href: '/admin/slow-movers', title: 'Slow-moving stock' },
        { href: '/admin/sku-match', title: 'SKU match' },
        { href: '/admin/collections', title: 'Collections' },
        { href: '/admin/measurements', title: 'Carton measurements' },
        { href: '/admin/bins', title: 'Bin capacity' },
        { href: '/admin/bins/assign', title: 'Assign products to bins' },
        { href: '/admin/count', title: 'Stock count' },
        { href: '/admin/catalog-health', title: 'Catalog health' },
        { href: '/admin/owner-questions', title: 'Owner questions' },
      ],
    },
    {
      title: 'Pricing',
      links: [
        { href: '/admin/price-list', title: 'Printable price list' },
        { href: '/admin/line-card', title: 'Photo line card' },
        { href: '/admin/promotions', title: 'Promotions' },
        { href: '/admin/sales-tax', title: 'Sales tax' },
        { href: '/admin/customer-tiers', title: 'Customer tiers' },
      ],
    },
    {
      title: 'QuickBooks & Erply',
      links: [
        { href: '/admin/quickbooks-changes', title: 'QuickBooks changes' },
        { href: '/admin/erply-readiness', title: 'Erply readiness' },
        { href: '/admin/import', title: 'Import from Excel' },
        { href: '/admin/imports', title: 'Import history' },
      ],
    },
    {
      title: 'System',
      links: [
        { href: '/admin/emails', title: 'Emails' },
        { href: '/admin/webhooks', title: 'Webhooks' },
        { href: '/admin/errors', title: 'Server errors' },
        { href: '/admin/backups', title: 'Backups' },
        { href: '/admin/database', title: dbUsage ? `Database size (${dbUsage.percent}%)` : 'Database size' },
        { href: '/admin/audit-log', title: 'Audit log' },
      ],
    },
    {
      title: 'Settings',
      links: [
        { href: '/admin/display-settings', title: 'Display settings' },
        { href: '/admin/accounts', title: 'Accounts' },
        { href: '/admin/2fa-setup', title: '2FA setup' },
      ],
    },
  ]
  const jobProblems = jobs.filter((j) => j.level === 'warning')

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-6xl mx-auto px-4 py-10">
        {/* Header */}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-2xl font-bold text-gray-900">Admin Dashboard</h1>
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <Link href="/admin/waiting" className="text-gray-600 hover:text-red-600">Waiting on people</Link>
            <Link href="/admin/guide" className="text-gray-600 hover:text-red-600">How to use the admin</Link>
            {/* Storefront with hidden/inactive products too, for admins only:
                lib/admin-catalog-view.ts. A plain <a>: it's a route handler
                that sets a cookie and redirects, not a page to prefetch. */}
            <a href="/admin/api/storefront-view?from=/" className="font-medium text-red-600 hover:text-red-700">
              View store with all products
            </a>
            <a href="/api/admin/auth?action=logout" className="text-gray-500 hover:text-gray-700">Sign out</a>
          </div>
        </div>

        {steps.length > 0 && <SetupSteps steps={steps} />}

        <Section title="To do">
          {todo.map((t) => <Tile key={t.href + t.title} {...t} />)}
          {reviews.length > 0 && <ReviewsTile items={reviews} />}
          {todo.length === 0 && reviews.length === 0 && (
            <p className="rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm text-gray-600 sm:col-span-2 lg:col-span-3">Nothing waiting.</p>
          )}
        </Section>

        {/* Background jobs: one line when all is well; opens by itself when one needs a look. */}
        {jobs.length > 0 && (
          <details open={jobProblems.length > 0} className="mb-8 rounded-lg border border-gray-200 bg-white px-4 py-3 shadow-sm">
            <summary className="cursor-pointer text-sm">
              <span className={`font-semibold ${jobProblems.length ? 'text-red-800' : 'text-gray-900'}`}>
                {jobProblems.length
                  ? `${jobProblems.length} background job${jobProblems.length === 1 ? '' : 's'} need${jobProblems.length === 1 ? 's' : ''} a look`
                  : `Background jobs: all ${jobs.filter((j) => j.level === 'ok').length} running OK`}
              </span>
              {!jobProblems.length && jobs.some((j) => j.level !== 'ok') && (
                <span className="ml-2 text-xs text-gray-600">({jobs.filter((j) => j.level !== 'ok').length} off or no data yet)</span>
              )}
            </summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {jobs.map((j) => <JobTile key={j.key} job={j} />)}
            </div>
          </details>
        )}

        <Section title="Everyday">
          {everyday.map((t) => <Tile key={t.href + t.title} {...t} />)}
        </Section>

        {/* Every other page, as compact links (collapsed until opened). */}
        <details className="mb-8 rounded-lg border border-gray-200 bg-white px-4 py-3 shadow-sm">
          <summary className="cursor-pointer text-sm font-semibold text-gray-900">More tools ({more.reduce((n, g) => n + g.links.length, 0)} pages)</summary>
          <div className="mt-4 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {more.map((g) => (
              <nav key={g.title} aria-label={g.title}>
                <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{g.title}</h2>
                <ul className="mt-2 space-y-1.5 text-sm">
                  {g.links.map((l) => (
                    <li key={l.href}>
                      <Link href={l.href} className="text-gray-800 hover:text-red-700 hover:underline">{l.title}</Link>
                    </li>
                  ))}
                </ul>
              </nav>
            ))}
          </div>
          <div className="mt-6 border-t border-gray-100 pt-4">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Bulk actions</h2>
            <p className="mt-2 text-sm font-semibold text-gray-900">Product visibility</p>
            <p className="mt-0.5 mb-3 text-xs text-gray-500">
              Hide every product that has no image. To show products again, unhide them in Products, or use Ready to
              show under Cleanup for products hidden only for want of a price.
            </p>
            <BulkVisibilityActions />
          </div>
        </details>
      </div>
    </div>
  )
}

interface TileProps {
  href: string
  title: string
  note: string
  tone?: 'red' | 'amber'
  age?: QueueAge | null
}

const TONES = {
  plain: 'border-gray-200 bg-white hover:border-red-300',
  amber: 'border-amber-200 bg-amber-50 hover:border-amber-400',
  red: 'border-red-200 bg-red-50 hover:border-red-400',
}

// One amber tile for all catalog review queues: a linked line per queue.
// Not a single link itself, so each queue keeps its own one-click link.
function ReviewsTile({ items }: { items: { href: string; label: string; age?: QueueAge | null }[] }) {
  return (
    <section aria-labelledby="catalog-reviews-h" className={`rounded-lg border px-4 py-3 shadow-sm ${TONES.amber}`}>
      <h3 id="catalog-reviews-h" className="text-sm font-semibold text-amber-900">Catalog reviews</h3>
      <ul className="mt-1 space-y-1 text-xs text-amber-800">
        {items.map((i) => (
          <li key={i.href + i.label}>
            <Link href={i.href} className="underline decoration-amber-400 underline-offset-2 hover:text-amber-950">{i.label}</Link>
            <AgeNote age={i.age ?? null} />
          </li>
        ))}
      </ul>
    </section>
  )
}

function Tile({ href, title, note, tone, age }: TileProps) {
  return (
    <Link href={href} className={`group block rounded-lg border px-4 py-3 shadow-sm transition-all hover:shadow-md ${TONES[tone ?? 'plain']}`}>
      <p className={`text-sm font-semibold ${tone === 'red' ? 'text-red-800' : tone === 'amber' ? 'text-amber-900' : 'text-gray-900 group-hover:text-red-600'}`}>
        {title}
      </p>
      <p className={`mt-0.5 text-xs ${tone === 'red' ? 'text-red-700' : tone === 'amber' ? 'text-amber-800' : 'text-gray-500'}`}>
        {note}
        <AgeNote age={age ?? null} />
      </p>
    </Link>
  )
}

const JOB_DOT: Record<JobHealth['level'], string> = {
  ok: 'bg-green-500',
  warning: 'bg-red-500',
  off: 'bg-gray-400',
  unknown: 'bg-amber-400',
}
const JOB_WORD: Record<JobHealth['level'], string> = { ok: 'OK', warning: 'Needs a look', off: 'Off', unknown: 'No data yet' }

function JobTile({ job }: { job: JobHealth }) {
  return (
    <Link
      href={job.href}
      className={`group block rounded-lg border px-4 py-3 shadow-sm transition-all hover:shadow-md ${job.level === 'warning' ? TONES.red : TONES.plain}`}
    >
      <p className="flex items-center gap-2 text-sm font-semibold text-gray-900 group-hover:text-red-600">
        <span className={`h-2 w-2 shrink-0 rounded-full ${JOB_DOT[job.level]}`} aria-hidden />
        {job.label}
        {/* gray-500 on the red-50 warning tile failed contrast */}
        <span className="ml-auto text-xs font-normal text-gray-700">{JOB_WORD[job.level]}</span>
      </p>
      <p className={`mt-0.5 text-xs ${job.level === 'warning' ? 'text-red-700' : 'text-gray-600'}`}>{job.message}</p>
    </Link>
  )
}

function SetupSteps({ steps }: { steps: SetupStep[] }) {
  const required = steps.filter((s) => !s.optional)
  const optional = steps.filter((s) => s.optional)
  const item = (s: SetupStep, n?: number) => (
    <li key={s.id} className="flex gap-3 py-2">
      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-amber-300 text-xs font-semibold text-amber-800">{n ?? '•'}</span>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-gray-900">
          {s.href ? <Link href={s.href} className="hover:text-red-600 hover:underline">{s.title} →</Link> : s.title}
        </p>
        <p className="mt-0.5 text-xs text-gray-600">{s.how}</p>
      </div>
    </li>
  )
  return (
    <section className="mb-8 rounded-xl border border-amber-200 bg-amber-50/60 px-4 py-3">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-amber-900">Your setup steps</h2>
      <p className="mt-1 text-xs text-amber-800">One-time steps only you can do. Each one disappears by itself once it&apos;s done.</p>
      {required.length > 0 && <ol className="mt-2 divide-y divide-amber-100">{required.map((s, i) => item(s, i + 1))}</ol>}
      {optional.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs font-semibold text-amber-900">Optional, recommended ({optional.length})</summary>
          <ul className="mt-1 divide-y divide-amber-100">{optional.map((s) => item(s))}</ul>
        </details>
      )}
    </section>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-gray-500">{title}</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
    </section>
  )
}
