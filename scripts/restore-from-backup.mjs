// restore-from-backup.mjs — put ONE table back to how a nightly backup had it
// (lib/backup.ts, /admin/backups). Deliberately a script, not a button.
//
//   node scripts/restore-from-backup.mjs --date=2026-12-07 --table=products                 dry run
//   node scripts/restore-from-backup.mjs --date=2026-12-07 --table=products --only=prod-1,prod-2
//   node scripts/restore-from-backup.mjs --date=2026-12-07 --table=products --apply
//   (optional --file=path/to/products.json.gz to use a downloaded file instead of the bucket)
//
// Rows in the backup that are gone live are put back; rows that differ are set
// back to the backup (only the columns the backup has). Rows created since the
// backup are LEFT ALONE: it never deletes. Every run writes a CSV of the plan
// under data/; --apply also writes one audit_log row per changed row (old ->
// new columns) and reads the rows back.
//
// Requires in .env.local: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
import fs from 'fs'
import path from 'path'
import { gunzipSync } from 'zlib'
import { config } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { planRestore, keyOf } from '../lib/backup-restore.ts'

config({ path: '.env.local', quiet: true })
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3)
const date = arg('date'), table = arg('table'), fileArg = arg('file'), onlyArg = arg('only')
const apply = process.argv.includes('--apply')
if (!table || (!date && !fileArg)) {
  console.error('Usage: node scripts/restore-from-backup.mjs --date=YYYY-MM-DD --table=<table> [--only=id1,id2] [--file=x.json.gz] [--apply]')
  process.exit(2)
}
if (!/^[a-z0-9_]+$/.test(table)) { console.error('Bad table name'); process.exit(2) }
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })

// 1. The backup file.
let buf
if (fileArg) buf = fs.readFileSync(fileArg)
else {
  const { data, error } = await db.storage.from('backups').download(`${date}/${table}.json.gz`)
  if (error || !data) { console.error(`No backup of ${table} on ${date}: ${error?.message ?? 'not found'}`); process.exit(1) }
  buf = Buffer.from(await data.arrayBuffer())
}
const backup = JSON.parse(gunzipSync(buf).toString('utf8'))
const key = backup.key
if (!Array.isArray(key) || !key.length) { console.error('The backup has no primary key recorded'); process.exit(1) }
if (backup.days) console.log(`Note: this backup only holds ${table} rows from the ${backup.days} days before ${backup.exportedAt}.`)

// 2. The live rows (paged; Supabase caps a select at 1,000).
const live = []
for (let from = 0; ; from += 1000) {
  let q = db.from(table).select('*')
  for (const k of key) q = q.order(k, { ascending: true })
  const { data, error } = await q.range(from, from + 999)
  if (error) { console.error(`Reading ${table}: ${error.message}`); process.exit(1) }
  live.push(...data); if (data.length < 1000) break
}

// 3. The plan.
const only = onlyArg ? new Set(onlyArg.split(',').map((s) => s.trim()).filter(Boolean)) : undefined
const plan = planRestore(backup.rows, live, key, only)
console.log(`${table} @ ${date ?? fileArg}: backup ${backup.rows.length} rows, live ${live.length}`)
console.log(`  put back (deleted since): ${plan.insert.length}`)
console.log(`  set back (changed since): ${plan.update.length}`)
console.log(`  unchanged: ${plan.same}${only ? '' : ` | created since (left alone): ${plan.liveOnly}`}`)
for (const u of plan.update.slice(0, 10)) console.log(`    ${keyOf(u.row, key).replace(/\u0000/g, '/')}: ${u.changed.join(', ')}`)

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
fs.mkdirSync('data', { recursive: true })
const csv = path.join('data', `restore-${table}-${date ?? 'file'}-${stamp}${apply ? '' : '-dry'}.csv`)
const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
fs.writeFileSync(csv, 'action,key,changed_columns\n' + [
  ...plan.insert.map((r) => ['put back', keyOf(r, key).replace(/\u0000/g, '/'), ''].map(q).join(',')),
  ...plan.update.map((u) => ['set back', keyOf(u.row, key).replace(/\u0000/g, '/'), u.changed.join(' ')].map(q).join(',')),
].join('\n'))
console.log(`plan written to ${csv}`)
if (!apply) { console.log('Dry run: nothing written. Add --apply to restore.'); process.exit(0) }

// 4. Apply: audit first, then upsert in chunks (every row carries the same
//    backed-up columns, so the bulk-upsert NULL trap doesn't apply).
const liveByKey = new Map(live.map((r) => [keyOf(r, key), r]))
const rows = [...plan.insert, ...plan.update.map((u) => u.row)]
if (!rows.length) { console.log('Nothing to restore.'); process.exit(0) }
const audit = rows.map((r) => {
  const l = liveByKey.get(keyOf(r, key))
  const cols = l ? plan.update.find((u) => u.row === r)?.changed ?? [] : Object.keys(r)
  return {
    action: l ? 'restore_from_backup_update' : 'restore_from_backup_insert',
    entity_type: table, entity_id: keyOf(r, key).replace(/\u0000/g, '/'), entity_label: `${table} @ backup ${date ?? fileArg}`,
    old_value: l ? JSON.stringify(Object.fromEntries(cols.map((c) => [c, l[c]]))).slice(0, 4000) : null,
    new_value: JSON.stringify(Object.fromEntries(cols.map((c) => [c, r[c]]))).slice(0, 4000),
    performed_by: 'script:restore-from-backup',
  }
})
for (let i = 0; i < audit.length; i += 500) {
  const { error } = await db.from('audit_log').insert(audit.slice(i, i + 500))
  if (error) { console.error(`audit_log insert failed, nothing restored: ${error.message}`); process.exit(1) }
}
let done = 0
for (let i = 0; i < rows.length; i += 500) {
  const { data, error } = await db.from(table).upsert(rows.slice(i, i + 500), { onConflict: key.join(',') }).select(key.join(','))
  if (error) { console.error(`restore failed at chunk ${i / 500 + 1}: ${error.message} (${done} rows restored before it)`); process.exit(1) }
  done += data?.length ?? 0
}
console.log(`restored ${done} of ${rows.length} rows; audit_log rows: ${audit.length}`)
