// revert-woo-visibility.ts
// Run with: node scripts/revert-woo-visibility.ts --since=2026-12-02T00:00:00Z              (dry run)
//           node scripts/revert-woo-visibility.ts --since=... [--until=...] [--sku=A,B] --apply
//
// Undoes what the hourly WordPress show/hide job (app/api/cron/woo-visibility)
// did in a time window: every product it drafted or published goes back to the
// status it had before. Reads the job's own audit_log rows (old_value
// "woo #<id> <status>", written BEFORE each change), so nothing else is needed.
//
// Guarded: a product is only restored if WordPress still has the status the job
// set (someone or something may have changed it since). The latest job change
// per product wins when a window holds several. Status only. Writes an
// audit_log row per restore. Dry run by default.
//
// Requires in .env.local: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
// WOO_STORE_URL, WOO_CONSUMER_KEY, WOO_CONSUMER_SECRET.

import path from 'path'
import { fileURLToPath } from 'url'
import { config } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { isWooConfigured, listWooProductStatuses, setWooProductStatuses } from '../lib/woo.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
config({ path: path.join(__dirname, '..', '.env.local'), quiet: true })

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const APPLY = process.argv.includes('--apply')
const since = arg('since')
const until = arg('until')
const onlySkus = new Set((arg('sku') ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))

if (!since || Number.isNaN(Date.parse(since))) {
  console.error('Usage: node scripts/revert-woo-visibility.ts --since=<ISO time> [--until=<ISO time>] [--sku=A,B] [--apply]')
  process.exitCode = 1
} else if (!isWooConfigured()) {
  console.error('WooCommerce is not configured in .env.local; nothing done.')
  process.exitCode = 1
} else {
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  let q = db.from('audit_log').select('created_at, action, entity_id, entity_label, old_value, new_value')
    .in('action', ['woo_product_drafted', 'woo_product_published'])
    .eq('performed_by', 'cron /api/cron/woo-visibility')
    .gte('created_at', since)
    .order('created_at', { ascending: true })
  if (until) q = q.lte('created_at', until)
  const { data: rows, error } = await q
  if (error) throw error

  // Latest job change per WordPress product, with the status from BEFORE the
  // first change in the window.
  const byWoo = new Map<number, { sku: string; productId: string; before: string; jobSet: string }>()
  for (const r of rows ?? []) {
    const m = /^woo #(\d+) (\w+)/.exec(String(r.old_value ?? ''))
    if (!m) continue
    const id = Number(m[1])
    if (onlySkus.size && !onlySkus.has(String(r.entity_label).toUpperCase())) continue
    const jobSet = String(r.new_value ?? '').startsWith('draft') ? 'draft' : 'publish'
    const prev = byWoo.get(id)
    byWoo.set(id, { sku: String(r.entity_label), productId: String(r.entity_id), before: prev?.before ?? m[2], jobSet })
  }

  const live = new Map((await listWooProductStatuses()).map((w) => [w.id, w.status]))
  const plan: { id: number; sku: string; productId: string; to: string }[] = []
  const skipped: string[] = []
  for (const [id, c] of byWoo) {
    const now = live.get(id)
    if (!now) skipped.push(`${c.sku}: no longer on WordPress`)
    else if (now !== c.jobSet) skipped.push(`${c.sku}: now ${now}, not the ${c.jobSet} the job set; left alone`)
    else if (c.before === c.jobSet) continue
    else plan.push({ id, sku: c.sku, productId: c.productId, to: c.before })
  }
  const byTo: Record<string, number> = {}
  for (const p of plan) byTo[p.to] = (byTo[p.to] ?? 0) + 1
  console.log(`${rows?.length ?? 0} job changes since ${since}${until ? ` until ${until}` : ''}; ${plan.length} to restore`, byTo, `; ${skipped.length} left alone`)
  for (const s of skipped.slice(0, 20)) console.log('  skip', s)

  if (!APPLY || plan.length === 0) {
    if (!APPLY) console.log('Dry run: nothing written. Rerun with --apply.')
  } else {
    const { error: aErr } = await db.from('audit_log').insert(plan.map((p) => ({
      action: 'woo_product_status_reverted', entity_type: 'product', entity_id: p.productId, entity_label: p.sku,
      old_value: `woo #${p.id}`, new_value: `${p.to} (undo of the show/hide job since ${since})`, performed_by: 'script scripts/revert-woo-visibility.ts',
    })))
    if (aErr) throw aErr
    const res = await setWooProductStatuses(plan.map((p) => ({ id: p.id, status: p.to as 'publish' | 'draft' })))
    const ok = plan.filter((p) => res.get(p.id)?.status === p.to).length
    console.log(`Restored ${ok}/${plan.length}.${ok < plan.length ? ' Failed: ' + plan.filter((p) => res.get(p.id)?.status !== p.to).map((p) => `${p.sku} (${res.get(p.id)?.error ?? 'no change'})`).join(', ') : ''}`)
  }
}
