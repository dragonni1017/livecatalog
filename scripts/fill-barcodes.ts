// fill-barcodes.ts
// Run with: node scripts/fill-barcodes.ts --plan=<file>                      (dry run)
//           node scripts/fill-barcodes.ts --plan=<file> --apply
//           node scripts/fill-barcodes.ts --undo=<undo file>
//
// Fills barcodes on products that have NONE, in Erply and in the catalog.
// The plan is a "sku,barcode,why" CSV or TSV (header optional). Replaces the
// one-off data/*barcode*-fill-*.ts scripts of 2026-11-25/30, same method:
//
//  - FILL ONLY. A product with a barcode in either system is skipped and
//    listed; existing barcodes are never changed (lib/barcode-fill.ts,
//    docs/memory/feedback-barcode-length-not-truncation.md).
//  - The whole plan is checked first: SKU in both systems, blank in both,
//    barcode on no other product in either, no SKU or barcode twice, and a
//    12/13-digit check digit that adds up (--allow-bad-check-digit to override
//    once the physical label confirms it).
//  - ERPLY FIRST (code2), read back, then the catalog row guarded on its
//    barcode still being blank. Erply is the master: the nightly sync copies
//    code2 onto products.barcode, so a catalog-only barcode would be blanked.
//  - audit_log row per product before writing; undo file and a log CSV in
//    data/ (local only, never committed). --undo clears exactly what a run set,
//    only where the barcode is still the one it set.
//
// Requires in .env.local: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ERPLY_*

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { config } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { fillBlocker, normalizeBarcode, parseFillPlan } from '../lib/barcode-fill.ts'
import { getErplyProductByBarcode, getErplyProductByCode, isConfigured, saveErplyProductBarcode } from '../lib/erply.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(__dirname, '..')
config({ path: path.join(ROOT, '.env.local'), quiet: true })

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const APPLY = process.argv.includes('--apply')
const ALLOW_BAD = process.argv.includes('--allow-bad-check-digit')
const planFile = arg('plan')
const undoFile = arg('undo')
const ACTOR = `script scripts/fill-barcodes.ts (${path.basename(planFile ?? undoFile ?? '')})`

type Done = { sku: string; barcode: string; erplyId: number; catalogId: string }

if (!isConfigured()) throw new Error('Erply is not configured in .env.local; nothing done.')
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })

if (undoFile) {
  const done: Done[] = JSON.parse(fs.readFileSync(path.resolve(undoFile), 'utf8'))
  let n = 0
  for (const d of done) {
    const e = await getErplyProductByCode(d.sku)
    if (normalizeBarcode(e?.barcode) !== d.barcode) { console.log(`  skip ${d.sku}: Erply barcode is now "${e?.barcode ?? ''}"`); continue }
    const { error: aErr } = await db.from('audit_log').insert({ action: 'product_barcode_cleared', entity_type: 'product', entity_id: d.catalogId, entity_label: d.sku, old_value: d.barcode, new_value: null, performed_by: `${ACTOR} --undo` })
    if (aErr) throw aErr
    await saveErplyProductBarcode(d.erplyId, '')
    await db.from('products').update({ barcode: null }).eq('id', d.catalogId).eq('barcode', d.barcode)
    n++
  }
  console.log(`Cleared ${n}/${done.length}.`)
} else if (!planFile) {
  console.error('Usage: node scripts/fill-barcodes.ts --plan=<sku,barcode,why file> [--apply] [--allow-bad-check-digit] | --undo=<undo file>')
  process.exitCode = 1
} else {
  const rows = parseFillPlan(fs.readFileSync(path.resolve(planFile), 'utf8'))
  const count = (k: 'sku' | 'barcode', v: string) => rows.filter((r) => (k === 'sku' ? r.sku.toUpperCase() === v.toUpperCase() : r.barcode === v)).length

  const plan: (Done & { why: string })[] = []
  for (const r of rows) {
    const { data: cat, error } = await db.from('products').select('id, sku, barcode').ilike('sku', r.sku)
    if (error) throw error
    const c = cat?.find((x) => x.sku.toUpperCase() === r.sku.toUpperCase())
    const e = await getErplyProductByCode(r.sku)
    const holder = r.barcode ? await getErplyProductByBarcode(r.barcode).catch(() => null) : null
    const { data: holders } = r.barcode ? await db.from('products').select('sku').eq('barcode', r.barcode) : { data: [] }
    const blocker = fillBlocker({
      sku: r.sku,
      barcode: r.barcode,
      catalogBarcode: c ? c.barcode : undefined,
      erplyBarcode: e ? e.barcode ?? null : undefined,
      catalogHolders: (holders ?? []).map((h) => h.sku).filter((s) => s.toUpperCase() !== r.sku.toUpperCase()),
      erplyHolder: holder && holder.sku.toUpperCase() !== r.sku.toUpperCase() ? holder.sku : null,
      duplicateInPlan: count('sku', r.sku) > 1 || count('barcode', r.barcode) > 1,
      allowBadCheckDigit: ALLOW_BAD,
    })
    console.log(`  ${blocker ? 'skip' : 'set '}  ${r.sku.padEnd(16)} ${r.barcode.padEnd(14)} ${blocker ? `(${blocker})` : r.why}`)
    if (!blocker) plan.push({ sku: c!.sku, barcode: r.barcode, erplyId: e!.productId, catalogId: c!.id, why: r.why })
  }
  console.log(`${plan.length} to set, ${rows.length - plan.length} skipped.`)

  if (!APPLY || plan.length === 0) {
    if (!APPLY) console.log('Dry run: nothing written. Rerun with --apply.')
  } else {
    const { error: auditErr } = await db.from('audit_log').insert(plan.map((p) => ({ action: 'product_barcode_set', entity_type: 'product', entity_id: p.catalogId, entity_label: p.sku, old_value: null, new_value: p.barcode, performed_by: `${ACTOR}${p.why ? `: ${p.why}` : ''}` })))
    if (auditErr) throw auditErr
    const done: Done[] = []
    const log: string[] = []
    for (const p of plan) {
      await saveErplyProductBarcode(p.erplyId, p.barcode)
      const back = await getErplyProductByCode(p.sku)
      if (normalizeBarcode(back?.barcode) !== p.barcode) { console.log(`  ! ${p.sku}: Erply read back "${back?.barcode ?? ''}"; catalog left alone`); log.push(`${p.sku},${p.barcode},erply did not read back`); continue }
      const write = db.from('products').update({ barcode: p.barcode }).eq('id', p.catalogId)
      let { data, error } = await write.is('barcode', null).select('id')
      if (!error && !data?.length) ({ data, error } = await db.from('products').update({ barcode: p.barcode }).eq('id', p.catalogId).eq('barcode', '').select('id'))
      if (error || !data?.length) { console.log(`  ! ${p.sku}: Erply set; catalog ${error?.message ?? 'changed meanwhile'} (the nightly sync will copy it)`); log.push(`${p.sku},${p.barcode},erply only`) }
      else log.push(`${p.sku},${p.barcode},erply + catalog`)
      done.push({ sku: p.sku, barcode: p.barcode, erplyId: p.erplyId, catalogId: p.catalogId })
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const base = path.join(ROOT, 'data', `barcode-fill-${path.basename(planFile).replace(/\.\w+$/, '')}-${stamp}`)
    fs.writeFileSync(`${base}-undo.json`, JSON.stringify(done, null, 2))
    fs.writeFileSync(`${base}-log.csv`, ['sku,barcode,result', ...log].join('\n') + '\n')
    console.log(`Set ${done.length}/${plan.length}. Log ${base}-log.csv; undo with --undo=${path.relative(ROOT, base)}-undo.json`)
  }
}
