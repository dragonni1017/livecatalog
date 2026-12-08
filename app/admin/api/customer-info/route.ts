import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { suggestionsCsv, type SuggestStatus } from '@/lib/customer-info-suggestions'
import { isMissingTable, loadSuggestions, SuggestionsUnavailableError } from '@/lib/customer-info-suggestions-db'

export const dynamic = 'force-dynamic'

// Customer info suggested by reps (migration 0103). Under /admin, so
// middleware.ts already requires the admin role. Nothing here writes to
// QuickBooks or qb_customer_directory: the office keys values into QuickBooks
// and the next customer pull brings them in.
//
// GET ?status=open|done|dismissed|all -> CSV for keying into QuickBooks
// POST { action: 'set', ids: string[], status: 'done' | 'dismissed' | 'open' }
// POST { action: 'done_in_quickbooks' } -> every open one QuickBooks already has = done

const STATUSES = ['open', 'done', 'dismissed'] as const
const MAX_IDS = 500

export async function GET(request: NextRequest) {
  const s = request.nextUrl.searchParams.get('status') ?? 'open'
  const status = (s === 'all' || (STATUSES as readonly string[]).includes(s) ? s : 'open') as SuggestStatus | 'all'
  try {
    const rows = await loadSuggestions(getAdminClient(), status, 10000)
    return new NextResponse(suggestionsCsv(rows), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="customer-info-${status}-${new Date().toISOString().slice(0, 10)}.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    if (err instanceof SuggestionsUnavailableError) return NextResponse.json({ error: err.message }, { status: 503 })
    console.error('[admin/customer-info] GET:', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not load.' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const db = getAdminClient()
    const actor = await getActorEmail()
    const now = new Date().toISOString()

    if (body.action === 'set') {
      const status = (STATUSES as readonly string[]).includes(body.status) ? (body.status as SuggestStatus) : null
      if (!status) return NextResponse.json({ error: 'Unknown status.' }, { status: 400 })
      const ids: string[] = Array.isArray(body.ids) ? [...new Set<string>(body.ids.filter((x: unknown): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)))] : []
      if (ids.length === 0) return NextResponse.json({ error: 'Choose at least one.' }, { status: 400 })
      if (ids.length > MAX_IDS) return NextResponse.json({ error: `At most ${MAX_IDS} at a time.` }, { status: 400 })
      const { data, error } = await db
        .from('customer_info_suggestions')
        .update(status === 'open' ? { status, resolved_by: null, resolved_at: null } : { status, resolved_by: actor, resolved_at: now })
        .in('id', ids)
        .select('id')
      if (isMissingTable(error)) return NextResponse.json({ error: new SuggestionsUnavailableError().message }, { status: 503 })
      if (error) throw new Error(error.message)
      await logAudit({ action: 'customer_info_suggestion_set', entity_type: 'customer_info_suggestion', entity_label: `${data?.length ?? 0} suggestion(s)`, new_value: status, performed_by: actor })
      return NextResponse.json({ ok: true, updated: data?.length ?? 0 })
    }

    if (body.action === 'done_in_quickbooks') {
      const open = await loadSuggestions(db, 'open', 10000)
      const ids = open.filter((r) => r.inQuickBooks).map((r) => r.id)
      let updated = 0
      for (let i = 0; i < ids.length; i += MAX_IDS) {
        const { data, error } = await db
          .from('customer_info_suggestions')
          .update({ status: 'done', resolved_by: actor, resolved_at: now })
          .in('id', ids.slice(i, i + MAX_IDS))
          .eq('status', 'open')
          .select('id')
        if (error) throw new Error(error.message)
        updated += data?.length ?? 0
      }
      if (updated) await logAudit({ action: 'customer_info_suggestion_set', entity_type: 'customer_info_suggestion', entity_label: `${updated} already in QuickBooks`, new_value: 'done', performed_by: actor })
      return NextResponse.json({ ok: true, updated })
    }

    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
  } catch (err) {
    if (err instanceof SuggestionsUnavailableError) return NextResponse.json({ error: err.message }, { status: 503 })
    console.error('[admin/customer-info] POST:', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not save. Please try again.' }, { status: 500 })
  }
}
