import type { getAdminClient } from '@/lib/supabase'
import { fillBlocker, normalizeBarcode } from '@/lib/barcode-fill'

type Db = ReturnType<typeof getAdminClient>

// Nightly blank-barcode fill from QuickBooks (/api/cron/barcode-fill, 10:30
// UTC: after the 08:00 Erply sync, before the 11:00 backup). The job done by
// hand 2026-12-16 (data/fill-barcodes-qb-blanks-*.mts + scripts/fill-barcodes.ts),
// same rules:
//
//  - Only products with NO barcode, where QuickBooks has exactly one plausible
//    barcode (8-14 digits; ~3,200 QuickBooks "barcodes" are the SKU or text)
//    for the SKU (qb_item_directory.barcode, 0119). Two different QuickBooks
//    barcodes for one SKU: left alone.
//  - fillBlocker (lib/barcode-fill.ts): blank in Erply too, the barcode on no
//    other product in either system, check digit adds up. Existing barcodes
//    are never changed.
//  - ERPLY FIRST (code2), read back, then the catalog row guarded on still
//    being blank. Erply is the master: the sync copies code2 onto the catalog.
//  - An audit_log row per product before writing, and one summary row
//    (BARCODE_AUTOFILL_ACTION) per run for the dashboard.
//
// Off with BARCODE_AUTOFILL=off. At most MAX_PER_RUN products a night.

export const BARCODE_AUTOFILL_ACTION = 'barcode_autofill_run'
export const MAX_PER_RUN = 30
const ACTOR = 'cron /api/cron/barcode-fill (QuickBooks item barcode)'
const PLAUSIBLE = /^\d{8,14}$/

export interface QbBarcodeRow { sku: string; barcode: string | null }
export interface BlankProduct { id: string; sku: string }

/** Candidates: blank products whose SKU has exactly one plausible QuickBooks barcode. Pure. */
export function planFromQb(blank: BlankProduct[], qb: QbBarcodeRow[]): { candidates: (BlankProduct & { barcode: string })[]; ambiguous: string[] } {
  const bySku = new Map<string, Set<string>>()
  for (const r of qb) {
    const b = normalizeBarcode(r.barcode)
    if (!PLAUSIBLE.test(b)) continue
    const k = r.sku.trim().toUpperCase()
    if (!bySku.has(k)) bySku.set(k, new Set())
    bySku.get(k)!.add(b)
  }
  const candidates: (BlankProduct & { barcode: string })[] = []
  const ambiguous: string[] = []
  for (const p of blank) {
    const vals = bySku.get(p.sku.trim().toUpperCase())
    if (!vals) continue
    if (vals.size > 1) { ambiguous.push(p.sku); continue }
    candidates.push({ ...p, barcode: [...vals][0] })
  }
  // The same barcode proposed for two products: neither (fillBlocker's plan rule).
  const count = new Map<string, number>()
  for (const c of candidates) count.set(c.barcode, (count.get(c.barcode) ?? 0) + 1)
  return { candidates: candidates.filter((c) => count.get(c.barcode) === 1), ambiguous }
}

export interface AutofillResult { ok: boolean; candidates: number; set: string[]; skipped: { sku: string; reason: string }[]; ambiguous: number; summary: string }

async function readAll<T>(q: (a: number, b: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let f = 0; ; f += 1000) {
    const { data, error } = await q(f, f + 999)
    if (error) throw new Error(error.message)
    out.push(...((data ?? []) as T[]))
    if (!data || (data as T[]).length < 1000) break
  }
  return out
}

/** One run. `apply: false` checks everything and writes nothing (no audit rows either). */
export async function runBarcodeAutofill(db: Db, { apply, deadlineMs = 240_000 }: { apply: boolean; deadlineMs?: number }): Promise<AutofillResult> {
  const started = Date.now()
  const erply = await import('@/lib/erply')
  if (!erply.isConfigured()) return { ok: false, candidates: 0, set: [], skipped: [], ambiguous: 0, summary: 'Erply is not configured.' }

  const { error: colErr } = await db.from('qb_item_directory').select('barcode').limit(1)
  if (colErr) return { ok: false, candidates: 0, set: [], skipped: [], ambiguous: 0, summary: 'qb_item_directory.barcode missing (migration 0119).' }
  const qb = await readAll<QbBarcodeRow>((a, b) => db.from('qb_item_directory').select('sku, barcode').not('barcode', 'is', null).order('qb_item_list_id').range(a, b))
  const blank = [
    ...(await readAll<BlankProduct>((a, b) => db.from('products').select('id, sku').is('barcode', null).order('id').range(a, b))),
    ...(await readAll<BlankProduct>((a, b) => db.from('products').select('id, sku').eq('barcode', '').order('id').range(a, b))),
  ]
  const { candidates, ambiguous } = planFromQb(blank, qb)

  const set: string[] = []
  const skipped: { sku: string; reason: string }[] = []
  for (const c of candidates) {
    if (set.length >= MAX_PER_RUN) { skipped.push({ sku: c.sku, reason: `over ${MAX_PER_RUN} this run (next night)` }); continue }
    if (Date.now() - started > deadlineMs) { skipped.push({ sku: c.sku, reason: 'out of time this run (next night)' }); continue }
    try {
      const e = await erply.getErplyProductByCode(c.sku)
      const holder = await erply.getErplyProductByBarcode(c.barcode).catch(() => null)
      const { data: holders } = await db.from('products').select('sku').eq('barcode', c.barcode)
      const { data: now } = await db.from('products').select('barcode').eq('id', c.id).maybeSingle()
      const blocker = fillBlocker({
        sku: c.sku,
        barcode: c.barcode,
        catalogBarcode: now ? (now as { barcode: string | null }).barcode : undefined,
        erplyBarcode: e ? e.barcode ?? null : undefined,
        catalogHolders: ((holders ?? []) as { sku: string }[]).map((h) => h.sku).filter((s) => s.toUpperCase() !== c.sku.toUpperCase()),
        erplyHolder: holder && holder.sku.toUpperCase() !== c.sku.toUpperCase() ? holder.sku : null,
        duplicateInPlan: false,
        allowBadCheckDigit: false,
      })
      if (blocker) { skipped.push({ sku: c.sku, reason: blocker }); continue }
      if (!apply) { set.push(c.sku); continue }

      const { error: aErr } = await db.from('audit_log').insert({ action: 'product_barcode_set', entity_type: 'product', entity_id: c.id, entity_label: c.sku, old_value: null, new_value: c.barcode, performed_by: ACTOR })
      if (aErr) { skipped.push({ sku: c.sku, reason: `audit row failed: ${aErr.message}` }); continue }
      await erply.saveErplyProductBarcode(e!.productId, c.barcode)
      const back = await erply.getErplyProductByCode(c.sku)
      if (normalizeBarcode(back?.barcode) !== c.barcode) { skipped.push({ sku: c.sku, reason: `Erply read back "${back?.barcode ?? ''}"; catalog left alone` }); continue }
      let { data: w } = await db.from('products').update({ barcode: c.barcode }).eq('id', c.id).is('barcode', null).select('id')
      if (!w?.length) ({ data: w } = await db.from('products').update({ barcode: c.barcode }).eq('id', c.id).eq('barcode', '').select('id'))
      // Erply holds it either way; the nightly sync copies it if the catalog write lost a race.
      set.push(c.sku)
    } catch (err) {
      skipped.push({ sku: c.sku, reason: err instanceof Error ? err.message.slice(0, 160) : 'failed' })
    }
  }

  const summary = `${apply ? 'Set' : 'Would set'} ${set.length} of ${candidates.length} candidates${skipped.length ? `, ${skipped.length} skipped` : ''}${ambiguous.length ? `, ${ambiguous.length} with two QuickBooks barcodes` : ''}.`
  if (apply) {
    await db.from('audit_log').insert({
      action: BARCODE_AUTOFILL_ACTION, entity_type: 'product', entity_label: 'nightly barcode fill',
      new_value: `${summary}${set.length ? ` Set: ${set.join(', ')}.` : ''}`.slice(0, 2000), performed_by: ACTOR,
    })
  }
  return { ok: true, candidates: candidates.length, set, skipped, ambiguous: ambiguous.length, summary }
}
