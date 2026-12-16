import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { NEWSLETTER_TABLE, type SignupRow } from '@/lib/newsletter'
import NewsletterTable from './NewsletterTable'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Newsletter' }

export const dynamic = 'force-dynamic'

const SHOWN = 500

// Newsletter / new-arrivals signups from the site footer (migration 0110).
// Collected only: nothing emails these addresses yet.
export default async function AdminNewsletterPage() {
  const db = getAdminClient()
  const [{ data, error }, { count }] = await Promise.all([
    db.from(NEWSLETTER_TABLE).select('email, source, created_at').order('created_at', { ascending: false }).limit(SHOWN),
    db.from(NEWSLETTER_TABLE).select('email', { count: 'exact' }).limit(1),
  ])
  const missing = !!error && (error.code === 'PGRST205' || error.code === '42P01')
  const rows = (data ?? []) as SignupRow[]
  const total = count ?? rows.length

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <Link href="/admin" className="text-sm text-red-700 underline hover:text-red-800">← Admin</Link>
      <h1 className="mt-1 text-2xl font-bold text-gray-900">Newsletter signups</h1>
      <p className="mt-1 max-w-3xl text-sm text-gray-600">
        Emails from the &ldquo;New arrivals by email&rdquo; form in the site footer. Nothing is sent to them
        automatically. Export the list to use it, and remove anyone who asks to be taken off.
      </p>
      {missing ? (
        <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Signups aren&apos;t set up yet: apply migration 0110_newsletter_signups.sql in the Supabase SQL editor.
        </p>
      ) : error ? (
        <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Couldn&apos;t load the list. Please reload.</p>
      ) : (
        <NewsletterTable initial={rows} total={total} shown={SHOWN} />
      )}
    </div>
  )
}
