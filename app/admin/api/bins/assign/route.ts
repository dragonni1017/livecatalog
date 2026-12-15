import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { logAudit } from '@/lib/audit'
import { MAX_BIN_ROWS, planBinAssignment, type BinRef, type ProductRef } from '@/lib/pick-bins'

export const dynamic = 'force-dynamic'

// Under /admin, so middleware.ts gates it behind the admin login.
//
// POST /admin/api/bins/assign { rows: [{ sku, bin }], apply? }
//   Plans the pick bins from the warehouse's sheet (lib/pick-bins.ts). Without
//   apply it only previews; with apply: true it saves the changes, logs the
//   old bins to the audit log, and reads them back.
// GET  /admin/api/bins/assign  -> CSV of every product's current pick bin.

type Db = ReturnType<typeof getAdminClient>
const NOT_SET_UP = 'Pick bins aren’t set up yet: run migration 0118 in the Supabase SQL editor.'

// Ordered by a unique column: range() over a non-unique sort drops rows.
async function loadProducts(db: Db): Promise<(ProductRef & { name: string; bin_code?: string })[] | null> {
  const all: (ProductRef & { name: string })[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('products').select('id, sku, name, pick_bin_id').order('id').range(from, from + 999)
    if (error) return null
    all.push(...((data ?? []) as (ProductRef & { name: string })[]))
    if (!data || data.length < 1000) return all
  }
}

async function loadBins(db: Db): Promise<BinRef[]> {
  const { data } = await db.from('bins').select('id, code, status').order('code').limit(5000)
  return (data ?? []) as BinRef[]
}

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as { rows?: unknown; apply?: unknown }
  if (!Array.isArray(body.rows) || body.rows.length === 0) return NextResponse.json({ error: 'No rows.' }, { status: 400 })
  if (body.rows.length > MAX_BIN_ROWS) return NextResponse.json({ error: `At most ${MAX_BIN_ROWS} rows.` }, { status: 400 })
  const rows = (body.rows as { sku?: unknown; bin?: unknown }[]).map((r) => ({ sku: String(r?.sku ?? '').slice(0, 64), bin: String(r?.bin ?? '').slice(0, 64) }))

  const db = getAdminClient()
  const products = await loadProducts(db)
  if (!products) return NextResponse.json({ error: NOT_SET_UP }, { status: 409 })
  const plan = planBinAssignment(rows, products, await loadBins(db))
  if (body.apply !== true) return NextResponse.json({ plan })
  if (!plan.changes.length) return NextResponse.json({ plan, applied: 0, verified: 0 })

  // One update per destination bin, in chunks: never a bulk upsert (CLAUDE.md:
  // a row missing a key blanks it).
  const byBin = new Map<string, string[]>()
  for (const c of plan.changes) byBin.set(c.toBinId, [...(byBin.get(c.toBinId) ?? []), c.productId])
  let applied = 0
  for (const [binId, ids] of byBin) {
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await db.from('products').update({ pick_bin_id: binId }).in('id', ids.slice(i, i + 200)).select('id')
      if (error) {
        console.error('[admin/bins/assign] update failed:', error.message)
        return NextResponse.json({ error: `Saved ${applied} of ${plan.changes.length} before an error: ${error.message}`, plan, applied }, { status: 500 })
      }
      applied += data?.length ?? 0
    }
  }

  await logAudit({
    action: 'pick_bins_assigned',
    entity_type: 'products',
    entity_label: `${plan.changes.length} pick bins from a sheet`,
    old_value: JSON.stringify(plan.changes.map((c) => ({ sku: c.sku, bin: c.from }))),
    new_value: JSON.stringify(plan.changes.map((c) => ({ sku: c.sku, bin: c.to }))),
  })

  // Read back: did every change land?
  const want = new Map(plan.changes.map((c) => [c.productId, c.toBinId]))
  let verified = 0
  const ids = [...want.keys()]
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('products').select('id, pick_bin_id').in('id', ids.slice(i, i + 200))
    for (const p of (data ?? []) as { id: string; pick_bin_id: string | null }[]) if (want.get(p.id) === p.pick_bin_id) verified++
  }
  return NextResponse.json({ plan, applied, verified })
}

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

export async function GET() {
  const db = getAdminClient()
  const products = await loadProducts(db)
  if (!products) return NextResponse.json({ error: NOT_SET_UP }, { status: 409 })
  const codeById = new Map((await loadBins(db)).map((b) => [b.id, b.code]))
  const lines = ['SKU,Name,Bin', ...products
    .sort((a, b) => a.sku.localeCompare(b.sku))
    .map((p) => [p.sku, p.name, p.pick_bin_id ? codeById.get(p.pick_bin_id) ?? '' : ''].map(csvCell).join(','))]
  return new NextResponse(lines.join('\r\n'), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="pick-bins-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  })
}
