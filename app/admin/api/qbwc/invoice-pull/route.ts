import { NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { invoiceLinesStatus, requestInvoicePull } from '@/lib/qb-invoice-pull'

export const dynamic = 'force-dynamic'

// QuickBooks invoice history pull (migration 0105, lib/qb-invoice-pull.ts).
// Under /admin, so middleware.ts requires the admin role. Like the customer
// pull this only flips a flag: the pull runs when Web Connector next polls.
//   GET  -> { pull, invoiceCount, lines: { lineCount, withLines, linesError } }
//   POST -> request a fresh pull of the last 12 months (409 if one is running)

export async function GET() {
  const db = getAdminClient()
  const { data: pull, error } = await db
    .from('qb_invoice_pull_state')
    .select('status, pulled_count, error_message, requested_at, completed_at, from_date')
    .eq('id', 1)
    .maybeSingle()
  if (error) {
    const missing = error.code === 'PGRST205' || error.code === '42P01'
    return NextResponse.json({ error: missing ? 'Run migration 0105_qb_invoices.sql first.' : error.message }, { status: missing ? 503 : 500 })
  }
  const { count } = await db.from('qb_invoices').select('txn_id', { count: 'exact' }).limit(1)
  // Line items for "Usually buys" (migration 0111).
  const lines = await invoiceLinesStatus(db)
  return NextResponse.json({ pull, invoiceCount: count ?? 0, lines })
}

export async function POST() {
  try {
    const r = await requestInvoicePull(getAdminClient(), { by: await getActorEmail() })
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[admin/qbwc/invoice-pull]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not request the pull.' }, { status: 500 })
  }
}
