import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { isRepOf, staffGuideGet, staffGuidePut } from '@/lib/order-guide-staff'

export const dynamic = 'force-dynamic'

// A rep viewing / editing the order guide of one of THEIR customers (profile's
// sales rep = this rep, migration 0092). Under /rep, so middleware.ts requires
// the rep role; ownership is checked here on every call.
//   GET (no email) -> { customers: [{ email, name, company }] } assigned to this rep
async function repEmail(): Promise<string | null> {
  const u = await getSessionUser()
  return u?.app_metadata?.role === 'rep' && u.email ? u.email.toLowerCase() : null
}

export async function GET(request: NextRequest) {
  const me = await repEmail()
  if (!me) return NextResponse.json({ error: 'Reps only.' }, { status: 403 })
  if (!request.nextUrl.searchParams.get('email')) {
    const { data, error } = await getAdminClient().from('customers').select('email, name, company').eq('assigned_rep_email', me).order('company')
    if (error) return NextResponse.json({ error: 'Could not load your customers.' }, { status: 500 })
    return NextResponse.json({ customers: data ?? [] })
  }
  return staffGuideGet(request, (db, email) => isRepOf(db, email, me))
}

export async function PUT(request: NextRequest) {
  const me = await repEmail()
  if (!me) return NextResponse.json({ error: 'Reps only.' }, { status: 403 })
  return staffGuidePut(request, (db, email) => isRepOf(db, email, me), me)
}
