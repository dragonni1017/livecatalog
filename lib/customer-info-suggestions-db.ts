// Loading rep-suggested customer info (migration 0103) with what QuickBooks
// has now, for /admin/customer-info and its CSV. Two plain queries, no embeds.
import { isInQuickBooks, qbValueOf, type DirValues, type SuggestionRow, type SuggestStatus } from '@/lib/customer-info-suggestions'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export type SuggestionView = SuggestionRow & { qbNow: string | null; inQuickBooks: boolean }

export class SuggestionsUnavailableError extends Error {
  constructor() {
    super('Run migration 0103_customer_info_suggestions.sql in the Supabase SQL editor first.')
  }
}
export const isMissingTable = (e: { code?: string } | null | undefined) => !!e && (e.code === 'PGRST205' || e.code === '42P01')

const COLS = 'id, qb_customer_list_id, customer_name, field, value, qb_value, suggested_by, suggested_at, status, resolved_by, resolved_at'

export async function loadSuggestions(db: Db, status: SuggestStatus | 'all', limit = 2000): Promise<SuggestionView[]> {
  let q = db.from('customer_info_suggestions').select(COLS).order('suggested_at', { ascending: false }).limit(limit)
  if (status !== 'all') q = q.eq('status', status)
  const { data, error } = await q
  if (isMissingTable(error)) throw new SuggestionsUnavailableError()
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as SuggestionRow[]
  const ids = [...new Set(rows.map((r) => r.qb_customer_list_id))]
  const dir = new Map<string, DirValues>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data: d, error: e } = await db
      .from('qb_customer_directory')
      .select('qb_customer_list_id, email, phone, company_name')
      .in('qb_customer_list_id', ids.slice(i, i + 200))
    if (e) throw new Error(e.message)
    for (const r of (d ?? []) as (DirValues & { qb_customer_list_id: string })[]) dir.set(r.qb_customer_list_id, r)
  }
  return rows.map((r) => {
    const cur = dir.get(r.qb_customer_list_id)
    return { ...r, qbNow: qbValueOf(r.field, cur), inQuickBooks: isInQuickBooks(r.field, r.value, cur) }
  })
}
