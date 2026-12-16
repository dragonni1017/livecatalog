import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import SendTestEmailButton from '@/components/admin/SendTestEmailButton'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Emails' }

export const dynamic = 'force-dynamic'

// Every email the site sent (migration 0087, lib/email.ts sendMail) and what
// the mail server said. Vercel keeps runtime logs for an hour, so this is the
// only record.

interface LogRow {
  id: number
  sent_at: string
  kind: string | null
  recipient: string
  subject: string
  from_address: string | null
  status: 'sent' | 'sent_fallback' | 'failed'
  error: string | null
}

const KIND: Record<string, string> = {
  order_customer: 'Order confirmation',
  order_reps: 'New order (to reps)',
  order_status: 'Order status',
  order_shipped: 'Order shipped',
  quote_response: 'Quote answer to rep',
  order_reply: 'Order reply',
  credit_application: 'Credit application',
  credit_application_decision: 'Credit decision',
  waiting_digest: 'Waiting digest',
  abandoned_cart: 'Abandoned cart',
  back_in_stock: 'Back in stock',
  low_stock: 'Low stock',
  resale_cert_reminder: 'Resale certificate reminder',
  test: 'Test',
}
const BADGE: Record<LogRow['status'], [string, string]> = {
  sent: ['Sent', 'bg-green-100 text-green-700'],
  sent_fallback: ['Sent from mailbox', 'bg-amber-100 text-amber-800'],
  failed: ['Failed', 'bg-red-100 text-red-700'],
}
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export default async function EmailsPage() {
  const { data, error } = await getAdminClient().from('email_log').select('*').order('sent_at', { ascending: false }).limit(200)
  const rows = (data ?? []) as LogRow[]
  const fallback = rows.find((r) => r.status === 'sent_fallback')

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-5xl mx-auto px-4 py-10">
        <Link href="/admin" className="text-sm text-gray-500 hover:text-gray-700">← Back to Dashboard</Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Emails</h1>
            <p className="mt-1 max-w-2xl text-sm text-gray-500">
              Every email the site sends and whether the mail server took it. If the server refuses the From address, it is resent
              from the mailbox itself (replies still go to the intended address) and shows as &ldquo;Sent from mailbox&rdquo;.
            </p>
          </div>
          <SendTestEmailButton />
        </div>

        {fallback && (
          <div className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p className="font-semibold">The mail server won&apos;t send as {fallback.error?.match(/^From (\S+) refused/)?.[1] ?? 'the configured sender'}.</p>
            <p className="mt-1">
              Emails still go out, from {fallback.from_address}. To send from the right address, in Vercel → Settings → Environment
              Variables either set <code className="font-mono">SALES_ALERT_FROM</code> to the mailbox ({fallback.from_address}), or allow
              that mailbox to send as the other address in Titan (an alias), then redeploy.
            </p>
          </div>
        )}

        {error ? (
          <p className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            Couldn&apos;t load the email log. If migration 0087 hasn&apos;t been applied yet, apply it first.
          </p>
        ) : rows.length === 0 ? (
          <p className="mt-6 text-sm text-gray-500">No emails logged yet. Logging started with migration 0087.</p>
        ) : (
          <div className="mt-6 overflow-x-auto rounded-xl border border-gray-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-gray-200 bg-gray-50 text-xs font-semibold uppercase tracking-wide text-gray-500">
                <tr><th className="px-3 py-2">When</th><th className="px-3 py-2">What</th><th className="px-3 py-2">To</th><th className="px-3 py-2">Result</th></tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((r) => (
                  <tr key={r.id} className="align-top">
                    <td className="px-3 py-2 whitespace-nowrap text-gray-700">{when(r.sent_at)}</td>
                    <td className="px-3 py-2">
                      <div className="text-gray-900">{KIND[r.kind ?? ''] ?? r.kind ?? 'Other'}</div>
                      <div className="text-xs text-gray-500">{r.subject}</div>
                    </td>
                    <td className="px-3 py-2 break-all text-gray-700">{r.recipient}</td>
                    <td className="px-3 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${BADGE[r.status][1]}`}>{BADGE[r.status][0]}</span>
                      {r.error && <div className="mt-1 max-w-xs text-xs text-gray-500">{r.error}</div>}
                    </td>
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
