import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { loadErrorGroups, type ErrorGroup } from '@/lib/error-log-db'
import ErrorList from './ErrorList'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Server errors' }

export const dynamic = 'force-dynamic'

// Server errors kept beyond Vercel's 1-hour log window (migration 0096,
// lib/error-log.ts). Unresolved first by default; ?all=1 includes resolved.
export default async function ErrorsPage({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const { all } = await searchParams
  const showAll = all === '1'
  let groups: ErrorGroup[] = []
  let loadError = false
  try {
    groups = await loadErrorGroups(getAdminClient(), 30)
  } catch {
    loadError = true
  }
  const shown = showAll ? groups : groups.filter((g) => !g.resolved)
  const unresolved = groups.filter((g) => !g.resolved).length

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6">
        <Link href="/admin" className="text-sm text-red-600 hover:text-red-700">← Admin</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Server errors</h1>
        {unresolved > 0 && <p className="mt-0.5 text-sm font-medium text-amber-700">{unresolved} unresolved in the last 30 days</p>}
        <p className="mt-1 text-sm text-gray-500">
          Errors from the live site, kept 90 days (Vercel only keeps its logs for an hour). The same error is grouped, with a
          count. Emails, tokens and keys are removed before anything is saved. Mark one resolved once it&apos;s fixed; if it
          happens again it reopens.{' '}
          <Link href={showAll ? '?' : '?all=1'} className="text-red-600 underline hover:text-red-700">
            {showAll ? 'Show unresolved only' : 'Include resolved'}
          </Link>
        </p>
      </div>
      {loadError ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Couldn&apos;t load errors. If this is new, run <code className="font-mono">supabase/migrations/0096_error_log.sql</code> in the
          Supabase SQL editor.
        </p>
      ) : shown.length === 0 ? (
        <p className="rounded-lg border border-gray-200 bg-white px-4 py-6 text-center text-sm text-gray-500">
          {showAll ? 'No errors in the last 30 days.' : 'No unresolved errors.'}
        </p>
      ) : (
        <ErrorList initialGroups={shown} />
      )}
    </div>
  )
}
