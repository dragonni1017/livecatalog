import { gzipSync } from 'zlib'
import type { getAdminClient } from '@/lib/supabase'

// Nightly backup of the business data (migration 0098, /admin/backups).
// One gzipped JSON file per table per night in the PRIVATE storage bucket
// `backups`: <YYYY-MM-DD>/<table>.json.gz, plus <YYYY-MM-DD>/manifest.json.
// Point: one bad script or edit can be undone (scripts/restore-from-backup.mjs
// restores ONE table, dry run first). Rebuildable data (logs, analytics,
// QuickBooks/Erply mirrors, rate limits) is left out on purpose.

type Db = ReturnType<typeof getAdminClient>

export const BACKUP_BUCKET = 'backups'

export interface BackupTable {
  table: string
  /** Primary key column(s): page order, and the upsert key for a restore. */
  key: string[]
  /** Only rows newer than this many days (by created_at). Default: all rows. */
  days?: number
}

// Exact names from supabase/migrations. A table that isn't there live is
// skipped and recorded in the manifest, never an error.
export const BACKUP_TABLES: BackupTable[] = [
  // Orders and customers
  { table: 'order_requests', key: ['id'] },
  { table: 'order_items', key: ['id'] },
  { table: 'customers', key: ['id'] },
  { table: 'customer_addresses', key: ['id'] },
  { table: 'return_requests', key: ['id'] },
  { table: 'return_request_items', key: ['id'] },
  { table: 'resale_certificates', key: ['id'] },
  { table: 'credit_applications', key: ['id'] },
  { table: 'back_in_stock_requests', key: ['id'] },
  { table: 'newsletter_signups', key: ['email'] },
  { table: 'webhook_endpoints', key: ['id'] },
  { table: 'erply_customers', key: ['customer_id'] },
  { table: 'customer_sync_skips', key: ['email'] },
  { table: 'order_guides', key: ['id'] },
  { table: 'order_guide_items', key: ['id'] },
  { table: 'saved_orders', key: ['id'] },
  { table: 'saved_order_items', key: ['id'] },
  { table: 'qb_sync_queue', key: ['id'] },
  // Sales reps: who each customer belongs to, and what reps sent the office
  { table: 'qb_rep_map', key: ['initials'] },
  { table: 'customer_rep_assignments', key: ['qb_customer_list_id'] },
  { table: 'customer_info_suggestions', key: ['id'] },
  { table: 'customer_followups', key: ['id'] },
  { table: 'rep_code_answers', key: ['code', 'rep_email'] },
  // Catalog and pricing
  { table: 'products', key: ['id'] },
  { table: 'categories', key: ['id'] },
  { table: 'product_categories', key: ['product_id', 'category_id'] },
  { table: 'collections', key: ['id'] },
  { table: 'collection_products', key: ['collection_id', 'product_id'] },
  { table: 'price_tiers', key: ['code'] },
  { table: 'promotions', key: ['id'] },
  { table: 'display_settings', key: ['id'] },
  { table: 'sales_tax_states', key: ['state'] },
  { table: 'search_synonyms', key: ['id'] },
  { table: 'alert_settings', key: ['id'] },
  { table: 'lyusa_submissions', key: ['sku', 'batch'] },
  // Review queues (decisions in progress)
  { table: 'case_count_review_items', key: ['id'] },
  { table: 'name_review_items', key: ['id'] },
  { table: 'description_review_items', key: ['id'] },
  { table: 'price_review_items', key: ['id'] },
  { table: 'qb_change_review_items', key: ['id'] },
  { table: 'owner_questions', key: ['id'] },
  // Links that took work to build
  { table: 'qb_customer_links', key: ['email'] },
  { table: 'qb_item_links', key: ['sku'] },
  { table: 'erply_woo_customer_links', key: ['id'] },
  // Warehouse
  { table: 'shipments', key: ['id'] },
  { table: 'shipment_lines', key: ['id'] },
  { table: 'stock_adjustments', key: ['id'] },
  { table: 'bins', key: ['id'] },
  { table: 'bin_types', key: ['id'] },
  // Stock counts (0121): the record of real counts, what was sent to Erply.
  { table: 'stock_counts', key: ['id'] },
  { table: 'stock_count_lines', key: ['id'] },
  // Purchase orders (0124): typed in by a person, exist nowhere else.
  { table: 'purchase_orders', key: ['id'] },
  { table: 'purchase_order_lines', key: ['id'] },
  { table: 'purchase_order_receipts', key: ['id'] },
  // History: the last 30 days is enough to see what a bad change did
  { table: 'audit_log', key: ['id'], days: 30 },
]

// Tables deliberately NOT backed up: rebuilt from QuickBooks / Erply, run
// logs, or short-lived. tests/backup.test.ts fails when a migration creates a
// table that is in neither list, so a new table can't be missed silently
// (8 were, 2026-12-08).
export const NOT_BACKED_UP: Record<string, string> = {
  qb_customer_directory: 'rebuilt by the QuickBooks customer pull',
  qb_item_directory: 'rebuilt by the QuickBooks item pull',
  qb_invoices: 'rebuilt by the QuickBooks invoice pull',
  qb_invoice_lines: 'rebuilt by the QuickBooks invoice pull',
  product_sales_stats: 'rebuilt from qb_invoice_lines (lib/sales-stats.ts)',
  product_pairs: 'rebuilt from qb_invoice_lines (lib/sales-stats.ts)',
  customer_item_cadence: 'rebuilt from qb_invoice_lines (lib/sales-stats.ts)',
  webhook_deliveries: 'a 30-day send log (lib/data-retention.ts)',
  qb_invoice_pull_state: 'pull progress',
  qb_open_invoice_pull_state: 'pull progress',
  qb_sales_reps: 'rebuilt by the QuickBooks sales rep pull',
  qb_sales_rep_pull_state: 'pull progress',
  qb_customer_pull_state: 'pull progress',
  qb_item_pull_state: 'pull progress',
  qb_sessions: 'Web Connector sessions',
  erply_sync_state: 'sync cursor',
  sync_runs: 'run log',
  import_runs: 'run log',
  job_runs: 'run log',
  job_locks: 'locks',
  woo_visibility_runs: 'run log',
  photo_checks: 'measured again from the photos (lib/photo-check.ts)',
  waiting_snapshots: 'rebuilt daily',
  email_log: 'log',
  error_log: 'log',
  analytics_events: 'page analytics, large',
  cart_sessions: 'short-lived carts',
  rate_limit_hits: 'short-lived counters',
}

export interface TableResult {
  table: string
  rows: number
  /** Gzipped bytes (estimated in a dry run). */
  bytes: number
  file: string | null
}
export interface Manifest {
  date: string
  startedAt: string
  finishedAt: string
  durationMs: number
  dry: boolean
  tables: TableResult[]
  skipped: { table: string; reason: string }[]
  totalRows: number
  totalBytes: number
  pruned: string[]
}

/** YYYY-MM-DD (UTC) for a backup folder. */
export function dateFolder(now: Date | number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10)
}

/**
 * Which backup folders to delete: keep the newest 30 days, plus the 1st of
 * each month for 12 months. Anything else (and anything that isn't a date
 * folder) is left alone only if it's a date we keep.
 */
export function backupsToPrune(folders: string[], today: string): string[] {
  const t = Date.parse(today + 'T00:00:00Z')
  const DAY = 86_400_000
  return folders.filter((f) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) return false // not ours: never touch
    const age = (t - Date.parse(f + 'T00:00:00Z')) / DAY
    if (age < 30) return false
    if (f.endsWith('-01') && age < 366) return false
    return true
  })
}

/** Missing table / not exposed: skip, don't fail. */
function isMissingTable(err: { code?: string; message?: string } | null): boolean {
  return !!err && (err.code === 'PGRST205' || err.code === '42P01' || /does not exist|schema cache/i.test(err.message ?? ''))
}

/** Every row of a table, 1,000 at a time (Supabase caps a select), in key order. */
export async function readAllRows(db: Db, t: BackupTable, now: number = Date.now()): Promise<{ rows: Record<string, unknown>[]; missing?: string }> {
  const rows: Record<string, unknown>[] = []
  for (let from = 0; ; from += 1000) {
    let q = db.from(t.table).select('*')
    if (t.days) q = q.gte('created_at', new Date(now - t.days * 86_400_000).toISOString())
    for (const k of t.key) q = q.order(k, { ascending: true })
    const { data, error } = await q.range(from, from + 999)
    if (error) {
      if (from === 0 && isMissingTable(error)) return { rows: [], missing: error.message }
      throw new Error(`${t.table}: ${error.message}`)
    }
    rows.push(...((data ?? []) as Record<string, unknown>[]))
    if (!data || data.length < 1000) break
  }
  return { rows }
}

function bucketMissing(message: string): boolean {
  return /bucket not found|not found/i.test(message)
}

export class BackupBucketMissing extends Error {
  constructor() {
    super('The backups storage bucket does not exist yet: run migration 0098_backups.sql in the Supabase SQL editor.')
  }
}

/**
 * Back up every table. dry = read and measure only, upload nothing. Tables
 * are handled one at a time so memory stays at one table's worth.
 */
export async function runBackup(db: Db, opts: { dry?: boolean; now?: number; tables?: BackupTable[] } = {}): Promise<Manifest> {
  const started = opts.now ?? Date.now()
  const date = dateFolder(started)
  const dry = !!opts.dry
  if (!dry) {
    // Fail fast with the fix, before reading every table.
    const { data: bucket } = await db.storage.getBucket(BACKUP_BUCKET)
    if (!bucket) throw new BackupBucketMissing()
  }
  const storage = db.storage.from(BACKUP_BUCKET)
  const tables: TableResult[] = []
  const skipped: { table: string; reason: string }[] = []

  for (const t of opts.tables ?? BACKUP_TABLES) {
    const { rows, missing } = await readAllRows(db, t, started)
    if (missing) { skipped.push({ table: t.table, reason: `not in the database (${missing.slice(0, 120)})` }); continue }
    const body = gzipSync(Buffer.from(JSON.stringify({ table: t.table, key: t.key, days: t.days ?? null, exportedAt: new Date().toISOString(), rows })))
    const file = `${date}/${t.table}.json.gz`
    if (!dry) {
      const { error } = await storage.upload(file, body, { contentType: 'application/gzip', upsert: true })
      if (error) {
        if (bucketMissing(error.message)) throw new BackupBucketMissing()
        throw new Error(`upload ${file}: ${error.message}`)
      }
    }
    tables.push({ table: t.table, rows: rows.length, bytes: body.length, file: dry ? null : file })
  }

  let pruned: string[] = []
  if (!dry) {
    const { data: top, error } = await storage.list('', { limit: 1000 })
    if (error) throw new Error(`listing backups: ${error.message}`)
    pruned = backupsToPrune((top ?? []).map((o) => o.name), date)
    for (const folder of pruned) {
      const { data: files } = await storage.list(folder, { limit: 1000 })
      const paths = (files ?? []).map((f) => `${folder}/${f.name}`)
      if (paths.length) await storage.remove(paths)
    }
  }

  const finished = Date.now()
  const manifest: Manifest = {
    date, startedAt: new Date(started).toISOString(), finishedAt: new Date(finished).toISOString(), durationMs: finished - started,
    dry, tables, skipped, totalRows: tables.reduce((s, t) => s + t.rows, 0), totalBytes: tables.reduce((s, t) => s + t.bytes, 0), pruned,
  }
  if (!dry) {
    const { error } = await storage.upload(`${date}/manifest.json`, Buffer.from(JSON.stringify(manifest, null, 1)), { contentType: 'application/json', upsert: true })
    if (error) throw new Error(`upload manifest: ${error.message}`)
  }
  return manifest
}

/** Recent backups for /admin/backups: newest first, with each night's manifest. */
export async function listBackups(db: Db, limit = 45): Promise<{ bucketMissing: boolean; backups: { date: string; manifest: Manifest | null }[] }> {
  // Listing a bucket that doesn't exist answers with an empty list, not an
  // error, so ask for the bucket itself first.
  const { data: bucket } = await db.storage.getBucket(BACKUP_BUCKET)
  if (!bucket) return { bucketMissing: true, backups: [] }
  const storage = db.storage.from(BACKUP_BUCKET)
  const { data, error } = await storage.list('', { limit: 1000 })
  if (error) throw new Error(error.message)
  const dates = (data ?? []).map((o) => o.name).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort().reverse().slice(0, limit)
  const backups = await Promise.all(dates.map(async (date) => {
    const { data: blob } = await storage.download(`${date}/manifest.json`)
    let manifest: Manifest | null = null
    if (blob) { try { manifest = JSON.parse(await blob.text()) } catch { manifest = null } }
    return { date, manifest }
  }))
  return { bucketMissing: false, backups }
}
