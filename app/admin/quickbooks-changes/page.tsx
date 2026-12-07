import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import QbChangesTable, { type ChangeRow } from '@/components/admin/QbChangesTable'

export const dynamic = 'force-dynamic'

// QuickBooks changes review (migration 0085, lib/qb-changes.ts). Every item
// pull is compared with the previous one; what changed waits here. Approving
// a price change writes Erply (tier price lists + retail) and the catalog from
// the new QuickBooks case price. The pull runs by itself once a day through
// the Web Connector (lib/qb-change-capture.ts), or from QuickBooks → Items.
const FIELDS = 'id, sku, kind, old_value, new_value, old_case_cents, new_case_cents, status, note, result, detected_at, product:products!qb_change_review_items_product_id_fkey(id, name, price_cents, case_price_cents, manually_hidden)'

export default async function QuickBooksChangesPage() {
  const db = getAdminClient()
  const [open, decided, tiers, pull] = await Promise.all([
    db.from('qb_change_review_items').select(FIELDS).in('status', ['pending', 'flagged']).order('detected_at', { ascending: true }),
    db.from('qb_change_review_items').select(FIELDS).in('status', ['approved', 'skipped']).order('decided_at', { ascending: false }).limit(300),
    db.from('price_tiers').select('code, case_multiplier, active'),
    db.from('qb_item_pull_state').select('status, completed_at, requested_at, error_message').eq('id', 1).maybeSingle(),
  ])
  const error = open.error ?? decided.error
  const rows = [...(open.data ?? []), ...(decided.data ?? [])] as unknown as ChangeRow[]
  const multipliers: Record<string, number> = {}
  for (const t of (tiers.data ?? []) as { code: string; case_multiplier: number | string | null; active: boolean }[]) {
    const m = Number(t.case_multiplier)
    if (t.active && m > 0) multipliers[t.code] = m
  }
  const p = pull.data as { status: string; completed_at: string | null; requested_at: string | null; error_message: string | null } | null
  const when = (s: string | null) => (s ? new Date(s).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short' }) : 'never')

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-6xl mx-auto px-4 py-10">
        <Link href="/admin" className="text-sm text-gray-500 hover:text-gray-700">← Back to Dashboard</Link>
        <div className="mt-2 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">QuickBooks Changes</h1>
            <p className="mt-1 max-w-3xl text-sm text-gray-500">
              What changed in QuickBooks since the last item pull. Approving a price change sets Erply (tier prices and retail) and the
              catalog from the new case price: retail = case ×2 up to the quarter, tiers = case ×1.1 / ×1.2 / ×1.5 up to the nickel.
              ly-usa.com follows once its ×2.4 price filter is removed. Flag keeps a row open with a note.
            </p>
          </div>
          <div className="shrink-0 text-right text-xs text-gray-500">
            <div>Last pull: {when(p?.completed_at ?? null)}</div>
            <div>Status: {p?.status ?? 'unknown'}{p?.status === 'error' && p.error_message ? ` (${p.error_message})` : ''}</div>
            <Link href="/admin/quickbooks/items" className="text-red-600 underline hover:text-red-700">Pull items now →</Link>
          </div>
        </div>
        {error ? (
          <p className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            Couldn&apos;t load the changes. If migration 0085 hasn&apos;t been applied yet, apply it first.
          </p>
        ) : (
          <div className="mt-6">
            <QbChangesTable rows={rows} multipliers={multipliers} />
          </div>
        )}
      </div>
    </div>
  )
}
