// load-description-review.ts
// Run with: node scripts/load-description-review.ts <descriptions.json> <batch>            (dry run)
//           node scripts/load-description-review.ts <descriptions.json> <batch> --apply
//
// Loads proposed product descriptions, a JSON array of
// { sku, description, problems? } (written from each product's photo), into
// description_review_items (migration 0082) for /admin/description-review.
// It writes NO description: that happens on the screen. A product that
// already has a real description (lib/product-description.ts) is left out
// and listed, since approving would be refused anyway. Re-running is safe:
// (batch, product_id) is unique and existing rows are kept with their status.

import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { config } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { meaningfulDescription } from '../lib/product-description.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(__dirname, '..')
config({ path: path.join(ROOT, '.env.local'), quiet: true })

const [fileArg, batch] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const APPLY = process.argv.includes('--apply')
if (!fileArg || !batch) {
  console.error('Usage: node scripts/load-description-review.ts <descriptions.json> <batch> [--apply]')
  process.exitCode = 1
} else {
  const input: { sku?: string; description?: string; problems?: string }[] = JSON.parse(fs.readFileSync(path.resolve(fileArg), 'utf8'))
  const wanted = input.filter((i) => i.sku?.trim() && i.description?.trim())

  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const bySku = new Map<string, { id: string; sku: string; name: string; description: string | null }>()
  const skus = [...new Set(wanted.map((i) => i.sku!.trim()))]
  for (let k = 0; k < skus.length; k += 200) {
    const { data, error } = await db.from('products').select('id, sku, name, description').in('sku', skus.slice(k, k + 200))
    if (error) throw error
    for (const p of data) bySku.set(p.sku, p)
  }

  const missing: string[] = []
  const described: string[] = []
  const seen = new Set<string>()
  // Every row carries every key (supabase-js sends one column list for the batch).
  const items: { batch: string; product_id: string; sku: string; proposed: string; problem: string }[] = []
  for (const i of wanted) {
    const sku = i.sku!.trim()
    const p = bySku.get(sku)
    if (!p) { missing.push(sku); continue }
    if (seen.has(p.id)) continue
    seen.add(p.id)
    if (meaningfulDescription(p.description, p.name)) { described.push(sku); continue }
    items.push({ batch, product_id: p.id, sku, proposed: i.description!.replace(/\s+/g, ' ').trim(), problem: (i.problems ?? '').trim() })
  }

  console.log(`${APPLY ? 'APPLYING' : '[DRY RUN]'} batch "${batch}": ${items.length} rows to load (${items.filter((i) => i.problem).length} with a photo note)`)
  if (missing.length) console.log(`  not in the catalog (${missing.length}): ${missing.join(', ')}`)
  if (described.length) console.log(`  already have a description, left out (${described.length}): ${described.join(', ')}`)

  if (APPLY && items.length) {
    for (let k = 0; k < items.length; k += 500) {
      const { error } = await db.from('description_review_items').upsert(items.slice(k, k + 500), { onConflict: 'batch,product_id', ignoreDuplicates: true })
      if (error) throw error
    }
    const { data: check, error: checkErr } = await db.from('description_review_items').select('id, status').eq('batch', batch)
    if (checkErr) throw checkErr
    console.log(`batch "${batch}" now has ${check.length} rows (${check.filter((c) => c.status === 'pending').length} to decide)`)
  }
}
