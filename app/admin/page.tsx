import Link from 'next/link'
import BulkVisibilityActions from '@/components/admin/BulkVisibilityActions'
import { getAdminClient } from '@/lib/supabase'
import { mb } from '@/lib/db-usage'
import type { QueueAge } from '@/lib/queue-age'
import type { JobHealth } from '@/lib/job-health'
import type { SetupStep } from '@/lib/setup-steps'
import type { WaitingItem } from '@/lib/waiting-on-people'
import { EMPTY_DASHBOARD, loadDashboard, type DashboardData } from '@/lib/admin-dashboard-load'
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
  // All counts load at once, each with its own fallback (lib/admin-dashboard-load.ts).
  let d: DashboardData
  try {
    d = await loadDashboard(getAdminClient())
  } catch (err) {
    console.error('[admin dashboard] load failed:', err instanceof Error ? err.message : err)
    d = EMPTY_DASHBOARD
  }
  const {
    qbPending, creditPending, stagedShipments, countsToApply, fakeStock, certPending, returnsWaiting, accountsWaiting,
    returnsNeedCredit, serverErrors, waiting, pricesToReview, namesToReview, pricesForErply, hiddenSearched, namesAge,
    descriptionsToReview, descriptionsAge, caseCountsToReview, caseCountsAge, pricesAge, qbChangesToReview, qbChangesAge,
    jobs, steps, emailFailed, emailFallback, dbUsage, repCodeClaims, managerWaiting, waitingOnPeople,
  } = d


  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
  const money = (cents: number) => '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  // Queues with something waiting (each hidden when empty), then the ones
  // without a count. Most urgent first: customers, then catalog decisions.
  const todo: TileProps[] = [
    ...(waiting && waiting.count > 0
      ? [{ href: '/admin/orders?view=followup', title: 'Needs follow-up', tone: 'red' as const, note: `${waiting.count} waiting · oldest ${plural(waiting.oldestCalendarDays, 'day')} · ${money(waiting.totalCents)}` }]
      : []),
    ...(managerWaiting > 0 ? [{ href: '/admin/orders?view=manager', title: 'Custom prices to approve', tone: 'amber' as const, note: `${plural(managerWaiting, 'rep order')} held until the prices are approved` }] : []),
    // Approved but not keyed after an hour: the Web Connector is stuck or an order failed (lib/admin-dashboard-load.ts).
    ...(qbPending > 0 ? [{ href: '/admin/quickbooks', title: 'Approved orders not in QuickBooks', tone: 'red' as const, note: `${plural(qbPending, 'approved order')} not keyed after an hour: check the Web Connector` }] : []),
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
        {waitingOnPeople.length > 0 && <WaitingOnOthers items={waitingOnPeople} />}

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

// Steps the new tools need from other people, with how long each has sat
// (lib/waiting-on-people.ts). Each line clears itself once done.
function WaitingOnOthers({ items }: { items: WaitingItem[] }) {
  return (
    <section className="mb-8 rounded-xl border border-gray-200 bg-white px-4 py-3" aria-labelledby="waiting-on-others">
      <h2 id="waiting-on-others" className="text-xs font-semibold uppercase tracking-wide text-gray-600">Waiting on others</h2>
      <p className="mt-1 text-xs text-gray-600">For the warehouse, purchasing and whoever answers quotes. Each line disappears by itself once it&apos;s done.</p>
      <ul className="mt-2 divide-y divide-gray-100">
        {items.map((w) => (
          <li key={w.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-sm">
            <span className="w-20 shrink-0 text-xs font-semibold uppercase tracking-wide text-gray-600">{w.who}</span>
            <Link href={w.href} className="min-w-0 flex-1 text-gray-900 hover:text-red-600 hover:underline">{w.title} →</Link>
            <span className="shrink-0 text-xs font-semibold text-amber-800">{w.age}</span>
          </li>
        ))}
      </ul>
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
