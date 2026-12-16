import { NextRequest, NextResponse } from 'next/server'
import { hasBearerSecret } from '@/lib/request-auth'

// GET /api/cron/barcode-fill  (Vercel Cron, daily 10:30 UTC; vercel.json)
//
// Fills blank product barcodes from QuickBooks item barcodes, Erply first
// (lib/barcode-autofill.ts). Never changes an existing barcode. Off with
// BARCODE_AUTOFILL=off. Every /api/* route is public (middleware.ts), so the
// CRON_SECRET bearer check is the only guard, and it fails closed.

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: NextRequest) {
  if (!hasBearerSecret(request, 'CRON_SECRET')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (process.env.BARCODE_AUTOFILL === 'off') return NextResponse.json({ ok: true, skipped: 'BARCODE_AUTOFILL=off' })
  const { getAdminClient } = await import('@/lib/supabase')
  const { runBarcodeAutofill } = await import('@/lib/barcode-autofill')
  try {
    const r = await runBarcodeAutofill(getAdminClient(), { apply: true })
    if (!r.ok) console.error('[cron/barcode-fill]', r.summary)
    return NextResponse.json({ ok: r.ok, summary: r.summary, set: r.set, skipped: r.skipped.slice(0, 50) }, { status: r.ok ? 200 : 500 })
  } catch (err) {
    console.error('[cron/barcode-fill] failed:', err)
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : 'failed' }, { status: 500 })
  }
}
