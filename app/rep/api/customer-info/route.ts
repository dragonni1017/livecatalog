import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { logAudit } from '@/lib/audit'
import { createRateLimiter } from '@/lib/rate-limit'
import { loadOneCustomerRep } from '@/lib/customer-reps'
import { qbValueOf, sameSuggestion, validateSuggestion } from '@/lib/customer-info-suggestions'

export const dynamic = 'force-dynamic'

// A rep suggesting missing info for one of THEIR QuickBooks customers
// (migration 0103). Under /rep, so middleware.ts requires the rep role;
// ownership (the customer's rep is this rep) is checked here on every call.
//   POST { listId, email?, phone?, company?, note? } -> { added, repeats }
const limiter = createRateLimiter({ name: 'customer-info-suggest', limit: 40, windowMs: 10 * 60_000 })
const missing = (e: { code?: string } | null | undefined) => !!e && (e.code === 'PGRST205' || e.code === '42P01')

export async function POST(request: NextRequest) {
  const user = await getSessionUser()
  const me = user?.app_metadata?.role === 'rep' && user.email ? user.email.toLowerCase() : null
  if (!me) return NextResponse.json({ error: 'Reps only.' }, { status: 403 })
  if (!(await limiter.hit(me))) return NextResponse.json({ error: 'Too many suggestions at once. Try again in a few minutes.' }, { status: 429 })
  try {
    const body = await request.json().catch(() => ({}))
    const listId = typeof body.listId === 'string' && body.listId.length <= 64 ? body.listId : ''
    const v = validateSuggestion(body)
    if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 })

    const db = getAdminClient()
    const c = listId ? await loadOneCustomerRep(db, listId) : null
    if (!c || c.rep !== me) return NextResponse.json({ error: 'Customer not found.' }, { status: 404 })

    const { data: open, error: openErr } = await db
      .from('customer_info_suggestions')
      .select('field, value')
      .eq('qb_customer_list_id', c.listId)
      .eq('status', 'open')
    if (missing(openErr)) return NextResponse.json({ error: 'Not set up yet: the office needs to run migration 0103.' }, { status: 503 })
    if (openErr) throw new Error(openErr.message)
    const fresh = v.rows.filter((r) => !(open ?? []).some((o: { field: string; value: string }) => sameSuggestion(o, r)))
    const dir = { email: c.email, phone: c.phone, company_name: c.companyName }
    if (fresh.length) {
      const name = c.companyName || c.fullName
      const { error } = await db.from('customer_info_suggestions').insert(fresh.map((r) => ({
        qb_customer_list_id: c.listId,
        customer_name: name,
        field: r.field,
        value: r.value,
        qb_value: qbValueOf(r.field, dir),
        suggested_by: me,
      })))
      if (error) throw new Error(error.message)
      await logAudit({
        action: 'customer_info_suggested',
        entity_type: 'qb_customer',
        entity_id: c.listId,
        entity_label: name,
        new_value: fresh.map((r) => r.field).join(', '),
        performed_by: me,
      })
    }
    return NextResponse.json({ added: fresh.length, repeats: v.rows.length - fresh.length })
  } catch (err) {
    console.error('[rep/customer-info] error:', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not save. Please try again.' }, { status: 500 })
  }
}
