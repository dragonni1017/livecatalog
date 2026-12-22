import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { ilikeExact } from '@/lib/order-access'
import { emailsOf, loadOneCustomerRep, REP_SOURCE_LABEL } from '@/lib/customer-reps'
import { ageLabel, startForContact } from '@/lib/saved-orders'
import { listSaved } from '@/lib/saved-orders-db'
import { loadCustomerShipTo } from '@/lib/customer-ship-to'
import StartOrderForCustomer from '@/components/rep/StartOrderForCustomer'
import UsuallyBuys from '@/components/rep/UsuallyBuys'
import { loadUsuallyBuys } from '@/lib/usually-buys'
import { loadDue } from '@/lib/due-to-reorder'
import SuggestCustomerInfo from '@/components/rep/SuggestCustomerInfo'
import { FIELD_LABEL, STATUS_LABEL, type SuggestionRow } from '@/lib/customer-info-suggestions'
import { daysSince, loadActivity, money, shortDate, type CustomerActivity } from '@/lib/customer-activity'
import { ago, loadFollowupHistory, OUTCOME_LABEL } from '@/lib/followups'
import LogCall from '@/components/LogCall'
import CustomerBalance from '@/components/rep/CustomerBalance'
import { INVOICES_ENABLED, loadCustomerInvoices, summarizeInvoices, todayPacific } from '@/lib/customer-invoices'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Customer' }

export const dynamic = 'force-dynamic'

const STATUS: Record<string, string> = { new: 'New', contacted: 'Contacted', converted: 'Converted', lost: 'Lost' }

function dollars(cents: number | null): string {
  return cents == null ? '—' : '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

// One of this rep's QuickBooks customers: contact details, website profile and
// order/quote history. Any customer whose rep isn't the signed-in rep is a 404
// (same as one that doesn't exist), so reps can't browse each other's customers.
export default async function RepCustomerPage({ params }: { params: Promise<{ listId: string }> }) {
  const { listId } = await params
  const user = await getSessionUser()
  const me = (user?.email ?? '').trim().toLowerCase()
  if (!user?.id || !me) notFound()
  const db = getAdminClient()
  const c = await loadOneCustomerRep(db, decodeURIComponent(listId))
  if (!c || c.rep !== me) notFound()

  const emails = emailsOf(c.email)
  type OrderRow = { id: string; reference_code: string; created_at: string; status: string; subtotal_cents: number | null }
  type Profile = { email: string; name: string | null; company: string | null; price_tier_code: string | null; assigned_rep_email: string | null }
  const [orderResults, profileRes] = await Promise.all([
    Promise.all(emails.map((e) => db.from('order_requests').select('id, reference_code, created_at, status, subtotal_cents').ilike('customer_email', ilikeExact(e)).is('dismissed_at', null).order('created_at', { ascending: false }).limit(50))),
    emails.length ? db.from('customers').select('email, name, company, price_tier_code, assigned_rep_email').in('email', emails) : Promise.resolve({ data: [] }),
  ])
  const byId = new Map<string, OrderRow>()
  for (const r of orderResults) for (const o of (r.data ?? []) as OrderRow[]) byId.set(o.id, o)
  const orders = [...byId.values()].sort((a, b) => b.created_at.localeCompare(a.created_at))
  const profiles = (profileRes.data ?? []) as Profile[]
  const tierCodes = [...new Set(profiles.map((p) => p.price_tier_code).filter(Boolean))] as string[]
  const { data: tiers } = tierCodes.length ? await db.from('price_tiers').select('code, label').in('code', tierCodes) : { data: [] }
  const tierLabel = new Map(((tiers ?? []) as { code: string; label: string }[]).map((t) => [t.code, t.label]))
  // Order guides need a website profile whose rep is this rep (app/rep/order-guides).
  const guideEmail = profiles.find((p) => p.assigned_rep_email?.toLowerCase() === me)?.email

  // "Start an order": the cart's checkout form starts with this customer's
  // details, and their website price tier when they have one.
  const customerLabel = c.companyName || c.fullName
  const profile = profiles[0]
  // Their ship-to options for the cart's picker: saved addresses, then past
  // orders' (lib/customer-ship-to.ts). Only reached for this rep's customer.
  const shipTo = await loadCustomerShipTo(db, emails, profiles.length > 0).catch(() => [])
  const start = startForContact(
    {
      name: profile?.name || c.fullName,
      company: customerLabel,
      email: emails[0] ?? '',
      phone: c.phone ?? '',
      rep: me,
    },
    shipTo,
  )
  const startTier = profiles.find((p) => p.price_tier_code)?.price_tier_code ?? null
  // QuickBooks invoice history (migration 0105); hidden until the first pull.
  const activity = await loadActivity(db, [c.listId]).catch(() => ({ ready: false, byId: new Map<string, CustomerActivity>(), pulledAt: null }))
  const act = activity.byId.get(c.listId)
  // What they owe (docs/CUSTOMER-INVOICES-PLAN.md phase 4): only once the
  // invoice details (0122) have been pulled, so no false zeros before that.
  const invoices = await loadCustomerInvoices(db, c.listId).catch(() => ({ rows: [], asOf: null }))
  // Off while QuickBooks' open balances aren't trustworthy (INVOICES_ENABLED).
  const hasBalance = INVOICES_ENABLED && invoices.rows.some((r) => r.is_paid != null)
  const today = todayPacific()
  const balance = hasBalance ? summarizeInvoices(invoices.rows, today) : null
  // Follow-up calls (migration 0107): null before it's applied, so the section hides.
  const callHistory = await loadFollowupHistory(db, c.listId)
  // Their regular items from QuickBooks invoice lines (migration 0111); hidden
  // until the first invoice pull with lines.
  const usual = await loadUsuallyBuys(db, c.listId)
  // Regular items they're late on (lib/due-to-reorder.ts, migration 0115).
  const due = (await loadDue(db, [c.listId])).byCustomer.get(c.listId) ?? []
  // This rep's open saved orders for the customer (by email, or by company
  // when QuickBooks has no email for them).
  const mySaved = (await listSaved(db, user.id).catch(() => [])).filter((o) =>
    (o.customer_email && emails.includes(o.customer_email)) || (o.company && o.company.trim().toLowerCase() === customerLabel.trim().toLowerCase()),
  )
  // "Suggest missing info" (migration 0103): hidden until the table exists.
  const sugRes = await db
    .from('customer_info_suggestions')
    .select('id, field, value, status, suggested_at')
    .eq('qb_customer_list_id', c.listId)
    .eq('suggested_by', me)
    .order('suggested_at', { ascending: false })
    .limit(20)
  const suggestAvailable = !sugRes.error
  const mySuggestions = (sugRes.data ?? []) as Pick<SuggestionRow, 'id' | 'field' | 'value' | 'status' | 'suggested_at'>[]

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-4xl px-4 py-10">
        <Link href="/rep/customers" className="text-sm text-red-600 hover:text-red-700">← My customers</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">{c.companyName || c.fullName}</h1>
        {c.companyName && c.fullName !== c.companyName && <p className="text-sm text-gray-600">QuickBooks name: {c.fullName}</p>}

        <dl className="mt-5 grid gap-4 rounded-xl border border-gray-200 bg-white p-5 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-gray-600">Email</dt><dd className="break-all text-gray-900">{emails.length ? emails.map((e) => <a key={e} href={`mailto:${e}`} className="block text-red-700 underline">{e}</a>) : (c.email || '—')}</dd></div>
          <div><dt className="text-xs text-gray-600">Phone</dt><dd className="text-gray-900">{c.phone ? <a href={`tel:${c.phone.replace(/[^\d+]/g, '')}`} className="text-red-700 underline">{c.phone}</a> : '—'}</dd></div>
          <div><dt className="text-xs text-gray-600">Sales rep</dt><dd className="text-gray-900">You{c.source && <span className="text-gray-600"> ({c.source === 'quickbooks' && c.salesRep ? `QuickBooks: ${c.salesRep}` : `${REP_SOURCE_LABEL[c.source]}${c.salesRep ? `, QuickBooks: ${c.salesRep}` : ''}`})</span>}</dd></div>
          <div>
            <dt className="text-xs text-gray-600">Website account</dt>
            <dd className="text-gray-900">
              {profiles.length === 0 ? 'No website profile' : profiles.map((p) => (
                <span key={p.email} className="block">{p.email}: {p.price_tier_code ? tierLabel.get(p.price_tier_code) ?? p.price_tier_code : 'no price tier'}</span>
              ))}
            </dd>
          </div>
          {activity.ready && (
            <div className="sm:col-span-2">
              <dt className="text-xs text-gray-600">QuickBooks invoices (last 12 months)</dt>
              <dd className="text-gray-900">
                {act
                  ? `${act.count} invoice${act.count === 1 ? '' : 's'}, ${money(act.totalCents)} · last on ${shortDate(act.last)} (${daysSince(act.last).toLocaleString()} days ago)`
                  : 'None'}
              </dd>
            </div>
          )}
        </dl>
        {balance && <CustomerBalance summary={balance} today={today} asOf={invoices.asOf} />}
        <StartOrderForCustomer customerLabel={customerLabel} start={start} tierCode={startTier} />
        {guideEmail && (
          <p className="mt-3 text-sm"><Link href={`/rep/order-guides?email=${encodeURIComponent(guideEmail)}`} className="text-red-700 underline">Order guide for this customer</Link></p>
        )}
        {usual.ready && <UsuallyBuys data={usual} due={due} customerLabel={customerLabel} start={start} tierCode={startTier} />}

        {/* Calls first: it's what a rep does from this page on the phone. */}
        {callHistory && (
          <section aria-labelledby="calls-h" className="mt-8">
            <h2 id="calls-h" className="text-lg font-semibold text-gray-900">Calls</h2>
            <div className="mt-2 rounded-xl border border-gray-200 bg-white p-4">
              <LogCall endpoint="/rep/api/followups" listId={c.listId} customerLabel={customerLabel} />
              {callHistory.length > 0 && (
                <ul aria-label="Calls to this customer" className="mt-3 divide-y divide-gray-100 text-sm">
                  {callHistory.map((f) => (
                    <li key={f.id} className="py-2">
                      <span className="font-medium text-gray-900">{OUTCOME_LABEL[f.outcome]}</span>
                      <span className="text-gray-600"> · {ago(f.logged_at)} · {f.logged_by === me ? 'you' : f.logged_by.split('@')[0]}</span>
                      {f.note && <span className="block text-gray-700">{f.note}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}

        <h2 className="mt-8 text-lg font-semibold text-gray-900">Your saved orders for this customer</h2>
        {mySaved.length === 0 ? (
          <p className="mt-2 text-sm text-gray-600">None. Start an order above, then use &quot;Save order&quot; in the cart to finish it later.</p>
        ) : (
          <>
            <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white text-sm">
              {mySaved.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                  <span className="font-medium text-gray-900">{o.label}</span>
                  <span className="text-gray-600">{o.item_count} item{o.item_count === 1 ? '' : 's'} · edited {ageLabel(o.updated_at)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-sm"><Link href="/saved-orders" className="text-red-700 underline">Resume one on Saved orders</Link></p>
          </>
        )}

        {suggestAvailable && (
          <>
            <SuggestCustomerInfo listId={c.listId} current={{ email: c.email?.trim() || null, phone: c.phone?.trim() || null, company: c.companyName?.trim() || null }} />
            {mySuggestions.length > 0 && (
              <ul aria-label="Your suggestions for this customer" className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white text-sm">
                {mySuggestions.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                    <span className="min-w-0 break-words text-gray-900"><span className="text-gray-600">{FIELD_LABEL[s.field]}:</span> {s.value}</span>
                    <span className={s.status === 'done' ? 'text-green-700' : s.status === 'dismissed' ? 'text-gray-500' : 'text-amber-800'}>
                      {STATUS_LABEL[s.status]} · {ageLabel(s.suggested_at)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        <h2 className="mt-8 text-lg font-semibold text-gray-900">Website orders and quotes</h2>
        {emails.length === 0 ? (
          <p className="mt-2 text-sm text-gray-600">QuickBooks has no email for this customer, so website orders can&apos;t be matched.</p>
        ) : orders.length === 0 ? (
          <p className="mt-2 text-sm text-gray-600">No website orders yet.</p>
        ) : (
          <div className="mt-2 overflow-x-auto rounded-xl border border-gray-200 bg-white">
            <table className="w-full text-sm">
              <caption className="sr-only">Website orders and quotes for this customer</caption>
              <thead className="bg-gray-50 text-left text-xs text-gray-600">
                <tr><th className="px-4 py-2">Date</th><th className="px-4 py-2">Reference</th><th className="px-4 py-2">Status</th><th className="px-4 py-2 text-right">Subtotal</th></tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td className="px-4 py-2 text-gray-700">{new Date(o.created_at).toLocaleDateString('en-US')}</td>
                    <td className="px-4 py-2 font-mono text-gray-900">{o.reference_code}</td>
                    <td className="px-4 py-2 text-gray-700">{STATUS[o.status] ?? o.status}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-gray-900">{dollars(o.subtotal_cents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
