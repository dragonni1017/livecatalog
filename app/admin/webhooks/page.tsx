import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { isMissingTable, type Delivery, type Endpoint } from '@/lib/webhooks'
import WebhooksManager from './WebhooksManager'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Webhooks' }

export const dynamic = 'force-dynamic'

// Outbound webhooks for order events (migration 0113, lib/webhooks.ts).
export default async function WebhooksPage() {
  const db = getAdminClient()
  const eps = await db.from('webhook_endpoints').select('id, url, description, events, secret, active, created_at').order('created_at')
  const dels = eps.error
    ? { data: [] }
    : await db.from('webhook_deliveries').select('id, endpoint_id, event, order_id, status, http_status, error, attempts, created_at, last_attempt_at').order('created_at', { ascending: false }).limit(50)
  const missing = isMissingTable(eps.error)

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <Link href="/admin" className="text-sm text-red-700 underline hover:text-red-800">← Admin</Link>
      <h1 className="mt-1 text-2xl font-bold text-gray-900">Webhooks</h1>
      <p className="mt-1 max-w-3xl text-sm text-gray-600">
        Send order events to another system: when an order is placed, and when its status changes. Each URL gets a signed JSON
        POST. Nothing is sent until you add a URL here.
      </p>
      {missing ? (
        <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Webhooks aren&apos;t set up yet: apply migration 0113_order_webhooks.sql in the Supabase SQL editor.
        </p>
      ) : eps.error ? (
        <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Couldn&apos;t load webhooks. Please reload.</p>
      ) : (
        <WebhooksManager initialEndpoints={(eps.data ?? []) as Endpoint[]} initialDeliveries={(dels.data ?? []) as Omit<Delivery, 'payload'>[]} />
      )}
      <details className="mt-8 rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-700">
        <summary className="cursor-pointer font-medium text-gray-900">For the developer of the receiving system</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>POST, <span className="font-mono">Content-Type: application/json</span>. Body: <span className="font-mono">{'{ id, event, created_at, data: { order, previous_status?, shipments? } }'}</span>; events <span className="font-mono">order.created</span>, <span className="font-mono">order.status_changed</span>, <span className="font-mono">order.shipped</span>, and <span className="font-mono">ping</span> for tests.</li>
          <li>Headers: <span className="font-mono">X-LYUSA-Event</span>, <span className="font-mono">X-LYUSA-Delivery</span> (same on a resend: use it to ignore repeats), <span className="font-mono">X-LYUSA-Timestamp</span> (unix seconds), <span className="font-mono">X-LYUSA-Signature: sha256=&lt;hex&gt;</span>.</li>
          <li>Verify: HMAC-SHA256 with the endpoint&apos;s secret over <span className="font-mono">&lt;timestamp&gt;.&lt;raw body&gt;</span>, compare in constant time, and reject timestamps more than 5 minutes old.</li>
          <li>Answer with any 2xx within 8 seconds. Redirects aren&apos;t followed; anything else shows as failed here and can be resent.</li>
          <li>Prices are in cents. <span className="font-mono">qty_pieces</span> is always pieces; <span className="font-mono">unit</span> / <span className="font-mono">unit_size</span> say how it was ordered.</li>
        </ul>
      </details>
    </div>
  )
}
