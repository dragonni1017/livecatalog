import type { getAdminClient } from '@/lib/supabase'
import type { ErrorSource } from '@/lib/error-log'

type Db = ReturnType<typeof getAdminClient>

export interface ErrorLogRow {
  fingerprint: string
  hour_bucket: string
  source: ErrorSource
  route: string | null
  method: string | null
  message: string
  detail: string | null
  count: number
  first_seen: string
  last_seen: string
  resolved_at: string | null
  resolved_by: string | null
}

/** One error across the hours it happened in (rows are per fingerprint per hour). */
export interface ErrorGroup {
  fingerprint: string
  source: ErrorSource
  route: string | null
  method: string | null
  message: string
  detail: string | null
  total: number
  hours: number
  first_seen: string
  last_seen: string
  /** Resolved only when every hour is resolved; a new occurrence reopens it. */
  resolved: boolean
  resolved_at: string | null
  resolved_by: string | null
}

/** Pure: newest first; message/detail from the most recent occurrence. */
export function groupErrors(rows: ErrorLogRow[]): ErrorGroup[] {
  const by = new Map<string, ErrorLogRow[]>()
  for (const r of rows) by.set(r.fingerprint, [...(by.get(r.fingerprint) ?? []), r])
  const groups: ErrorGroup[] = []
  for (const [fingerprint, list] of by) {
    const latest = list.reduce((a, b) => (b.last_seen > a.last_seen ? b : a))
    const resolved = list.every((r) => r.resolved_at)
    groups.push({
      fingerprint,
      source: latest.source,
      route: latest.route,
      method: latest.method,
      message: latest.message,
      detail: latest.detail,
      total: list.reduce((s, r) => s + r.count, 0),
      hours: list.length,
      first_seen: list.reduce((a, r) => (r.first_seen < a ? r.first_seen : a), list[0].first_seen),
      last_seen: latest.last_seen,
      resolved,
      resolved_at: resolved ? latest.resolved_at : null,
      resolved_by: resolved ? latest.resolved_by : null,
    })
  }
  return groups.sort((a, b) => b.last_seen.localeCompare(a.last_seen))
}

const FIELDS = 'fingerprint, hour_bucket, source, route, method, message, detail, count, first_seen, last_seen, resolved_at, resolved_by'

/** Error groups seen in the last `days` days. Throws if the table is missing. */
export async function loadErrorGroups(db: Db, days = 30): Promise<ErrorGroup[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const { data, error } = await db.from('error_log').select(FIELDS).gte('last_seen', since).order('last_seen', { ascending: false }).limit(2000)
  if (error) throw new Error(error.message)
  return groupErrors((data ?? []) as ErrorLogRow[])
}

/** Distinct unresolved errors seen in the last 24 h, for the dashboard. 0 if the table is missing. */
export async function countRecentUnresolved(db: Db): Promise<number> {
  const since = new Date(Date.now() - 86_400_000).toISOString()
  const { data, error } = await db.from('error_log').select('fingerprint').is('resolved_at', null).gte('last_seen', since).limit(2000)
  if (error) return 0
  return new Set((data ?? []).map((r) => r.fingerprint)).size
}
