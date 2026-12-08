import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gunzipSync } from 'zlib'
import { NextRequest } from 'next/server'
import fs from 'fs'
import path from 'path'
import { backupsToPrune, dateFolder, readAllRows, runBackup, BackupBucketMissing, BACKUP_TABLES, NOT_BACKED_UP, type BackupTable } from '@/lib/backup'
import { planRestore } from '@/lib/backup-restore'

// A fake Supabase client: tables are arrays served in pages; storage records
// uploads/removals. `missing` tables answer like PostgREST does.
function fakeDb(opts: { tables?: Record<string, Record<string, unknown>[]>; missing?: string[]; bucketMissing?: boolean; folders?: string[] } = {}) {
  const uploads: { path: string; body: Buffer }[] = []
  const removed: string[] = []
  const ranges: [string, number, number][] = []
  const db = {
    from(table: string) {
      const q = {
        select: () => q, order: () => q, gte: () => q,
        range: async (a: number, b: number) => {
          ranges.push([table, a, b])
          if (opts.missing?.includes(table)) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` } }
          return { data: (opts.tables?.[table] ?? []).slice(a, b + 1), error: null }
        },
      }
      return q
    },
    storage: {
      getBucket: async () => (opts.bucketMissing ? { data: null, error: { message: 'Bucket not found' } } : { data: { id: 'backups' }, error: null }),
      from: () => ({
        upload: async (path: string, body: Buffer) => opts.bucketMissing ? { error: { message: 'Bucket not found' } } : (uploads.push({ path, body }), { error: null }),
        list: async (prefix: string) => ({ data: prefix ? [{ name: 'a.json.gz' }, { name: 'manifest.json' }] : (opts.folders ?? []).map((name) => ({ name })), error: null }),
        remove: async (paths: string[]) => { removed.push(...paths); return { error: null } },
      }),
    },
  }
  return { db: db as never, uploads, removed, ranges }
}

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${String(i).padStart(5, '0')}`, v: i }))

describe('backupsToPrune', () => {
  it('keeps 30 days and the 1st of each month for a year', () => {
    const f = ['2026-12-07', '2026-11-08', '2026-11-07', '2026-11-01', '2026-10-15', '2026-01-01', '2025-12-01', '2025-11-01', 'not-a-date']
    // 2025-12-01 is 371 days old: the 13th monthly, so it goes too.
    expect(backupsToPrune(f, '2026-12-07')).toEqual(['2026-11-07', '2026-10-15', '2025-12-01', '2025-11-01'])
  })
  it('dateFolder is the UTC day', () => {
    expect(dateFolder(Date.UTC(2026, 11, 7, 23, 59))).toBe('2026-12-07')
  })
})

describe('readAllRows', () => {
  it('pages 1,000 at a time until a short page', async () => {
    const { db, ranges } = fakeDb({ tables: { products: rows(2345) } })
    const r = await readAllRows(db, { table: 'products', key: ['id'] })
    expect(r.rows).toHaveLength(2345)
    expect(ranges.map(([, a, b]) => [a, b])).toEqual([[0, 999], [1000, 1999], [2000, 2999]])
  })
  it('reports a missing table instead of throwing', async () => {
    const { db } = fakeDb({ missing: ['bins'] })
    expect((await readAllRows(db, { table: 'bins', key: ['id'] })).missing).toMatch(/schema cache/)
  })
})

describe('runBackup', () => {
  const tables: BackupTable[] = [{ table: 'products', key: ['id'] }, { table: 'orders', key: ['id'] }, { table: 'bins', key: ['id'] }]
  const now = Date.UTC(2026, 11, 7, 11)

  it('dry run: counts and sizes every table, uploads nothing, records skipped tables', async () => {
    const { db, uploads } = fakeDb({ tables: { products: rows(1500), orders: rows(3) }, missing: ['bins'] })
    const m = await runBackup(db, { dry: true, now, tables })
    expect(uploads).toEqual([])
    expect(m.tables.map((t) => [t.table, t.rows])).toEqual([['products', 1500], ['orders', 3]])
    expect(m.totalRows).toBe(1503)
    expect(m.tables.every((t) => t.bytes > 0 && t.file === null)).toBe(true)
    expect(m.skipped.map((s) => s.table)).toEqual(['bins'])
  })

  it('real run: one gzipped JSON per table + a manifest, then prunes old folders', async () => {
    const { db, uploads, removed } = fakeDb({ tables: { products: rows(2), orders: rows(1) }, missing: ['bins'], folders: ['2026-12-06', '2026-10-01', '2026-10-02'] })
    const m = await runBackup(db, { now, tables })
    expect(uploads.map((u) => u.path)).toEqual(['2026-12-07/products.json.gz', '2026-12-07/orders.json.gz', '2026-12-07/manifest.json'])
    const products = JSON.parse(gunzipSync(uploads[0].body).toString())
    expect(products.rows).toHaveLength(2)
    expect(products.key).toEqual(['id'])
    expect(m.pruned).toEqual(['2026-10-02'])
    expect(removed).toEqual(['2026-10-02/a.json.gz', '2026-10-02/manifest.json'])
    expect(JSON.parse(uploads[2].body.toString()).totalRows).toBe(3)
  })

  it('says to run migration 0098 when the bucket is missing', async () => {
    const { db } = fakeDb({ tables: { products: rows(1) }, bucketMissing: true })
    await expect(runBackup(db, { now, tables: [tables[0]] })).rejects.toBeInstanceOf(BackupBucketMissing)
    await expect(runBackup(db, { now, tables: [tables[0]] })).rejects.toThrow(/0098/)
  })
})

describe('runAndRecordBackup (lock + job_runs)', () => {
  afterEach(() => { vi.resetModules(); vi.doUnmock('@/lib/job-lock'); vi.doUnmock('@/lib/job-runs'); vi.doUnmock('@/lib/backup') })

  it('does not start when another run holds the lock', async () => {
    const recorded: unknown[] = []
    vi.doMock('@/lib/job-lock', () => ({ requestJobRun: async () => 'queued', finishJobRun: async () => {} }))
    vi.doMock('@/lib/job-runs', () => ({ recordJobRun: async (_db: unknown, r: unknown) => { recorded.push(r) } }))
    const runBackup = vi.fn()
    vi.doMock('@/lib/backup', async (orig) => ({ ...(await orig<typeof import('@/lib/backup')>()), runBackup }))
    const { runAndRecordBackup } = await import('@/lib/backup-run')
    const r = await runAndRecordBackup({} as never, 'test')
    expect(r.status).toBe('busy')
    expect(runBackup).not.toHaveBeenCalled()
  })

  it('records a clear error (and releases the lock) when the bucket is missing', async () => {
    const recorded: { status: string; message: string }[] = []
    const finish = vi.fn(async () => {})
    vi.doMock('@/lib/job-lock', () => ({ requestJobRun: async () => 'run', finishJobRun: finish }))
    vi.doMock('@/lib/job-runs', () => ({ recordJobRun: async (_db: unknown, r: { status: string; message: string }) => { recorded.push(r) } }))
    vi.doMock('@/lib/backup', async (orig) => {
      const real = await orig<typeof import('@/lib/backup')>()
      return { ...real, runBackup: async () => { throw new real.BackupBucketMissing() } }
    })
    const { runAndRecordBackup } = await import('@/lib/backup-run')
    const r = await runAndRecordBackup({} as never, 'test')
    expect(r.status).toBe('error')
    expect(recorded[0]).toMatchObject({ status: 'error' })
    expect(recorded[0].message).toMatch(/migration 0098/)
    expect(finish).toHaveBeenCalled()
  })
})

describe('/api/cron/backup auth', () => {
  const env = process.env.CRON_SECRET
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
  afterEach(() => { process.env.CRON_SECRET = env })

  it('rejects when CRON_SECRET is unset, missing or wrong', async () => {
    const { GET } = await import('@/app/api/cron/backup/route')
    delete process.env.CRON_SECRET
    expect((await GET(new NextRequest('http://x/api/cron/backup', { headers: { authorization: 'Bearer anything' } }))).status).toBe(401)
    process.env.CRON_SECRET = 's3cret'
    expect((await GET(new NextRequest('http://x/api/cron/backup'))).status).toBe(401)
    expect((await GET(new NextRequest('http://x/api/cron/backup', { headers: { authorization: 'Bearer nope' } }))).status).toBe(401)
  })
})

describe('planRestore', () => {
  const backup = [{ id: 'a', name: 'A', price: 1 }, { id: 'b', name: 'B', price: 2 }, { id: 'c', name: 'C', price: 3 }]
  const live = [{ id: 'a', name: 'A', price: 1, extra: 'x' }, { id: 'b', name: 'B!', price: 2 }, { id: 'd', name: 'D', price: 4 }]

  it('puts back deleted rows, sets back changed ones, leaves new live rows alone', () => {
    const p = planRestore(backup, live, ['id'])
    expect(p.insert.map((r) => r.id)).toEqual(['c'])
    expect(p.update).toEqual([{ row: backup[1], changed: ['name'] }])
    expect(p.same).toBe(1) // 'a': live's extra column isn't in the backup, so it isn't touched
    expect(p.liveOnly).toBe(1) // 'd' was created since: never deleted
  })
  it('--only limits it to the given keys', () => {
    const p = planRestore(backup, live, ['id'], new Set(['c']))
    expect(p.insert.map((r) => r.id)).toEqual(['c'])
    expect(p.update).toEqual([])
  })
  it('handles composite keys', () => {
    const p = planRestore([{ product_id: 'p', category_id: 'c1' }], [{ product_id: 'p', category_id: 'c2' }], ['product_id', 'category_id'])
    expect(p.insert).toHaveLength(1)
    expect(p.liveOnly).toBe(1)
  })
})

describe('every table is either backed up or deliberately not', () => {
  // Tables the migrations create (comments stripped), minus ones they drop.
  function migrationTables(): Set<string> {
    const dir = path.join(process.cwd(), 'supabase', 'migrations')
    const created = new Set<string>()
    const dropped = new Set<string>()
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
      const sql = fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/).map((l) => l.replace(/--.*$/, '')).join('\n')
      for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi)) { created.add(m[1].toLowerCase()); dropped.delete(m[1].toLowerCase()) }
      for (const m of sql.matchAll(/drop\s+table\s+(?:if\s+exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi)) dropped.add(m[1].toLowerCase())
    }
    for (const t of dropped) created.delete(t)
    return created
  }

  it('no table from supabase/migrations is missing from both lists', () => {
    const listed = new Set([...BACKUP_TABLES.map((t) => t.table), ...Object.keys(NOT_BACKED_UP)])
    const tables = migrationTables()
    expect(tables.size).toBeGreaterThan(50) // the scan really found the migrations
    expect([...tables].filter((t) => !listed.has(t)).sort()).toEqual([])
    // ...and every name in the lists is a real table (catches typos). products
    // and categories predate supabase/migrations, so no migration creates them.
    const base = new Set(['products', 'categories'])
    expect([...listed].filter((t) => !tables.has(t) && !base.has(t)).sort()).toEqual([])
  })

  it('no table is in both lists, and none is listed twice', () => {
    const names = BACKUP_TABLES.map((t) => t.table)
    expect(names.filter((t) => t in NOT_BACKED_UP)).toEqual([])
    expect(names.length).toBe(new Set(names).size)
  })

  it('covers the tables people type into this week (2026-12-08 gap)', () => {
    const names = new Set(BACKUP_TABLES.map((t) => t.table))
    for (const t of ['saved_orders', 'saved_order_items', 'qb_rep_map', 'customer_rep_assignments', 'customer_info_suggestions', 'order_guides', 'order_guide_items', 'search_synonyms']) {
      expect(names.has(t), t).toBe(true)
    }
  })
})
