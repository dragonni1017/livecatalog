import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { loadProfilePlan } from '@/lib/profile-backfill-load'

export const dynamic = 'force-dynamic'

// "Create profiles for registered accounts" (lib/profile-backfill.ts). Under
// /admin, so middleware.ts already requires the admin role.
//
// GET  -> the plan: { create: [...], alreadyHaveProfile, skipped, erplyLoaded }
// POST { emails: string[] } -> creates profiles for those emails, taken from a
//   plan recomputed here (never from the client's rows), so only accounts that
//   still have no profile are created and nothing existing is overwritten.
export async function GET() {
  try {
    return NextResponse.json(await loadProfilePlan(getAdminClient()))
  } catch (err) {
    console.error('[admin/customers/backfill GET]', err)
    return NextResponse.json({ error: 'Could not build the list. Please try again.' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const wanted = new Set(
      (Array.isArray(body.emails) ? body.emails : [])
        .filter((e: unknown): e is string => typeof e === 'string')
        .map((e: string) => e.trim().toLowerCase()),
    )
    if (wanted.size === 0) return NextResponse.json({ error: 'Choose at least one account.' }, { status: 400 })

    const db = getAdminClient()
    const plan = await loadProfilePlan(db)
    const rows = plan.create
      .filter((p) => wanted.has(p.email))
      // Every row carries every key (CLAUDE.md bulk-insert rule).
      .map((p) => ({ email: p.email, name: p.name, company: p.company, price_tier_code: p.price_tier_code, assigned_rep_email: p.assigned_rep_email }))
    if (rows.length === 0) return NextResponse.json({ created: 0, note: 'Those accounts already have profiles.' })

    let created = 0
    for (let i = 0; i < rows.length; i += 500) {
      // ignoreDuplicates: a profile added meanwhile (unique email) is left alone.
      const { data, error } = await db.from('customers').upsert(rows.slice(i, i + 500), { onConflict: 'email', ignoreDuplicates: true }).select('id')
      if (error) throw new Error(error.message)
      created += data?.length ?? 0
    }

    const actor = await getActorEmail()
    await logAudit({
      action: 'customer_profiles_backfilled',
      entity_type: 'customer',
      entity_label: `${created} profile(s) for registered accounts`,
      new_value: rows.map((r) => `${r.email}${r.price_tier_code ? ` [${r.price_tier_code}]` : ''}${r.assigned_rep_email ? ` rep ${r.assigned_rep_email}` : ''}`).join(', ').slice(0, 4000),
      performed_by: actor,
    })
    return NextResponse.json({ created })
  } catch (err) {
    console.error('[admin/customers/backfill POST]', err)
    return NextResponse.json({ error: 'Could not create the profiles. Please try again.' }, { status: 500 })
  }
}
