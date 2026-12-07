// Read-only check for migration 0095_lock_price_columns.sql. Run it right after
// applying the migration (and any time later):
//   node scripts/check-price-lockdown.mjs            (checks https://lyusa.app)
//   SITE=http://localhost:3456 node scripts/check-price-lockdown.mjs
// Passes when the public (anon) key can no longer read any price column, can
// still read the other product columns, the site's own (secret-key) reads
// still see prices, and the live catalog still lists real products
// (CLAUDE.md: a migration that breaks public reads fails silently).
// Exits 1 on any failure. Writes nothing.
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'

for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/)
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
}
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL
const SITE = (process.env.SITE ?? 'https://lyusa.app').replace(/\/$/, '')
const anon = createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
const admin = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY)

let failures = 0
const check = (name, ok, extra = '') => {
  if (!ok) failures++
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
}
const denied = (r) => !!r.error && /permission denied|42501/i.test(`${r.error.code} ${r.error.message}`)

console.log('Public (anon) key')
for (const col of ['price_cents', 'case_price_cents', 'held_price_cents', 'volume_tiers']) {
  const r = await anon.from('products').select(`id, ${col}`).limit(1)
  check(`cannot read ${col}`, denied(r), r.error ? r.error.message : `got ${JSON.stringify(r.data)}`)
}
const star = await anon.from('products').select('*').limit(1)
check('cannot read select=* (it includes prices)', denied(star), star.error ? star.error.message : 'returned rows')
const sorted = await anon.from('products').select('id').order('price_cents').limit(1)
check('cannot sort by price either', !!sorted.error, 'sorted by price without an error')
const ok = await anon.from('products').select('id, sku, name, image_url, stock_qty, category_id').eq('is_active', true).limit(3)
check('can still read non-price columns', !ok.error && (ok.data?.length ?? 0) > 0, ok.error?.message)
const cats = await anon.from('categories').select('id, name').limit(1)
check('categories still public', !cats.error && (cats.data?.length ?? 0) > 0, cats.error?.message)

console.log('Secret key (what the site uses)')
const srv = await admin.from('products').select('id, price_cents').gt('price_cents', 0).limit(1)
check('server reads still see prices', !srv.error && (srv.data?.length ?? 0) > 0, srv.error?.message)
const { count, error: countErr } = await admin
  .from('products').select('id', { count: 'exact' }).eq('is_active', true).eq('manually_hidden', false).limit(1)
check('visible product count readable', !countErr && (count ?? 0) > 0, countErr?.message ?? `count ${count}`)

console.log(`Live catalog (${SITE})`)
for (const path of ['/', '/?q=bow', '/new-arrivals']) {
  const res = await fetch(SITE + path)
  const html = await res.text()
  const cards = new Set([...html.matchAll(/href="\/product\/([^"?#]+)"/g)].map((m) => m[1])).size
  check(`${path} lists products (${cards} found, of ${count} visible)`, res.ok && cards > 0, `HTTP ${res.status}, ${cards} product links`)
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
