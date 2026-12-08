import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { listActiveRepEmails } from '@/lib/reps'
import { emailsOf, initialsKey } from '@/lib/customer-reps'
import { declineRepCodeAnswer, settleAnswersForCode } from '@/lib/rep-code-questions'

export const dynamic = 'force-dynamic'

// Customers' sales reps (migration 0101, lib/customer-reps.ts). Under /admin,
// so middleware.ts already requires the admin role. Nothing here writes to
// QuickBooks: site assignments win over QuickBooks' Rep field on this site only.
//
// POST { action: 'assign', listIds: string[], repEmail: string | null }
//   repEmail = an active rep: set that rep for those QuickBooks customers (and on
//   any website profile with the same email, so order auto-assignment agrees).
//   repEmail = null: remove the site assignment (falls back to QuickBooks).
// POST { action: 'map', initials: string, repEmail: string | null }
//   QuickBooks Rep initials -> rep account (null removes the mapping). Mapping
//   a code also settles reps' answers for it (migration 0109): that rep's yes
//   is approved, anyone else's is declined.
// POST { action: 'answer', initials, repEmail, decision: 'approve' | 'decline' }
//   A rep said a code is theirs (/rep, lib/rep-code-questions.ts). Approve maps
//   the code to that rep, exactly like 'map'; decline just records it.

const MAX_IDS = 500
const missing = (e: { code?: string } | null | undefined) => !!e && (e.code === 'PGRST205' || e.code === '42P01')
const MIGRATION = 'Run migration 0101_customer_reps.sql in the Supabase SQL editor first.'

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const db = getAdminClient()
    const actor = await getActorEmail()
    const repEmail = body.repEmail === null || body.repEmail === '' ? null : typeof body.repEmail === 'string' ? body.repEmail.trim().toLowerCase() : undefined
    if (repEmail === undefined) return NextResponse.json({ error: 'Choose a rep (or none).' }, { status: 400 })
    if (repEmail) {
      const reps = await listActiveRepEmails(db)
      if (!reps.includes(repEmail)) return NextResponse.json({ error: 'That is not an active rep account.' }, { status: 400 })
    }

    if (body.action === 'answer') {
      const initials = initialsKey(typeof body.initials === 'string' ? body.initials : '')
      if (!initials || initials.length > 41 || !repEmail) return NextResponse.json({ error: 'Missing code or rep.' }, { status: 400 })
      if (body.decision === 'decline') {
        const r = await declineRepCodeAnswer(db, initials, repEmail, actor)
        if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
        await logAudit({ action: 'rep_code_answer_declined', entity_type: 'qb_rep_map', entity_id: initials, entity_label: `QuickBooks rep ${initials}`, new_value: `not ${repEmail}`, performed_by: actor })
        return NextResponse.json({ ok: true })
      }
      if (body.decision !== 'approve') return NextResponse.json({ error: 'Approve or decline.' }, { status: 400 })
      // Fall through to the mapping below, which settles the answers.
      body.action = 'map'
    }

    if (body.action === 'map') {
      const initials = initialsKey(typeof body.initials === 'string' ? body.initials : '')
      if (!initials || initials.length > 41) return NextResponse.json({ error: 'Missing QuickBooks rep initials.' }, { status: 400 })
      const { error } = repEmail
        ? await db.from('qb_rep_map').upsert({ initials, rep_email: repEmail, updated_by: actor, updated_at: new Date().toISOString() })
        : await db.from('qb_rep_map').delete().eq('initials', initials)
      if (missing(error)) return NextResponse.json({ error: MIGRATION }, { status: 503 })
      if (error) throw new Error(error.message)
      if (repEmail) await settleAnswersForCode(db, initials, repEmail, actor)
      await logAudit({ action: 'qb_rep_mapped', entity_type: 'qb_rep_map', entity_id: initials, entity_label: `QuickBooks rep ${initials}`, new_value: repEmail ?? 'unmapped', performed_by: actor })
      return NextResponse.json({ ok: true })
    }

    if (body.action === 'assign') {
      const listIds: string[] = Array.isArray(body.listIds) ? [...new Set<string>(body.listIds.filter((x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 64))] : []
      if (listIds.length === 0) return NextResponse.json({ error: 'Choose at least one customer.' }, { status: 400 })
      if (listIds.length > MAX_IDS) return NextResponse.json({ error: `At most ${MAX_IDS} customers at a time.` }, { status: 400 })

      // Only real QuickBooks customers.
      const { data: dir, error: dirErr } = await db.from('qb_customer_directory').select('qb_customer_list_id, full_name, email').in('qb_customer_list_id', listIds)
      if (dirErr) throw new Error(dirErr.message)
      const found = (dir ?? []) as { qb_customer_list_id: string; full_name: string; email: string | null }[]
      if (found.length === 0) return NextResponse.json({ error: 'None of those customers are in the QuickBooks list.' }, { status: 400 })
      const ids = found.map((r) => r.qb_customer_list_id)
      const now = new Date().toISOString()

      const { error } = repEmail
        ? await db.from('customer_rep_assignments').upsert(ids.map((id) => ({ qb_customer_list_id: id, rep_email: repEmail, set_by: actor, set_at: now })))
        : await db.from('customer_rep_assignments').delete().in('qb_customer_list_id', ids)
      if (missing(error)) return NextResponse.json({ error: MIGRATION }, { status: 503 })
      if (error) throw new Error(error.message)

      // Keep website profiles in step (order auto-assignment reads them first).
      let profilesUpdated = 0
      if (repEmail) {
        const emails = [...new Set(found.flatMap((r) => emailsOf(r.email)))]
        if (emails.length) {
          const { data: upd } = await db.from('customers').update({ assigned_rep_email: repEmail, updated_at: now }).in('email', emails).select('id')
          profilesUpdated = upd?.length ?? 0
        }
      }
      await logAudit({
        action: repEmail ? 'customer_rep_assigned' : 'customer_rep_cleared',
        entity_type: 'qb_customer',
        entity_label: `${ids.length} QuickBooks customer(s)`,
        new_value: `${repEmail ?? 'cleared (QuickBooks rep applies)'}: ${found.map((r) => r.full_name).join(', ')}`.slice(0, 4000),
        performed_by: actor,
      })
      return NextResponse.json({ ok: true, updated: ids.length, profilesUpdated })
    }

    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
  } catch (err) {
    console.error('[admin/customer-reps] error:', err)
    return NextResponse.json({ error: 'Could not save. Please try again.' }, { status: 500 })
  }
}
