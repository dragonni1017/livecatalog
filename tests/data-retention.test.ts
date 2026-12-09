import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// Nightly clean-up (lib/data-retention.ts): what's deleted, what's never
// deleted, and that /api/cron/backup only cleans up after a good backup.

type Del = { table: string; filters: string[] }
const st = vi.hoisted(() => ({
  deletes: [] as Del[],
  failTable: '' as string,
  counts: {} as Record<string, number>,
  backup: 'ok' as 'ok' | 'failed' | 'busy',
  audits: [] as Record<string, unknown>[],
}))
vi.mock('../lib/audit', () => ({ logAudit: async (a: Record<string, unknown>) => { st.audits.push(a) } }))
vi.mock('../lib/backup-run', () => ({
  runAndRecordBackup: async () =>
    st.backup === 'ok' ? { status: 'ok', manifest: { date: '2026-12-09', totalRows: 10, totalBytes: 100 } } : { status: st.backup, message: 'nope' },
}))
const fakeDb = {
  from: (table: string) => {
    const d: Del = { table, filters: [] }
    const b: Record<string, unknown> = {
      delete: () => b,
      lt: (c: string, v: string) => { d.filters.push(`${c}<${v}`); return b },
      not: (c: string, op: string, v: string) => { d.filters.push(`${c} not ${op} ${v}`); return b },
      then: (res: (v: unknown) => void) => {
        st.deletes.push(d)
        res(table === st.failTable ? { count: null, error: { message: 'timeout' } } : { count: st.counts[table] ?? 0, error: null })
      },
    }
    return b
  },
}
vi.mock('../lib/supabase', () => ({ getAdminClient: () => fakeDb }))

const { runRetention, retentionSummary, RETENTION } = await import('../lib/data-retention')
const { GET } = await import('../app/api/cron/backup/route')
const now = new Date('2026-12-09T11:00:00Z')

beforeEach(() => {
  st.deletes = []
  st.failTable = ''
  st.counts = { qb_sessions: 6412, analytics_events: 0, webhook_deliveries: 3, audit_log: 12 }
  st.backup = 'ok'
  st.audits = []
  delete process.env.DATA_RETENTION
  process.env.CRON_SECRET = 'cron-secret'
})

describe('runRetention', () => {
  it('keeps 30 days of Web Connector visits, 6 months of analytics, 30 days of webhook deliveries, 1 year of change history', async () => {
    const r = await runRetention(fakeDb, now)
    expect(st.deletes.map((d) => [d.table, d.filters[0]])).toEqual([
      ['qb_sessions', 'opened_at<2026-11-09T11:00:00.000Z'],
      ['analytics_events', 'created_at<2026-06-09T11:00:00.000Z'],
      ['webhook_deliveries', 'created_at<2026-11-09T11:00:00.000Z'],
      ['audit_log', 'created_at<2025-12-09T11:00:00.000Z'],
    ])
    expect(r).toEqual([{ table: 'qb_sessions', deleted: 6412 }, { table: 'analytics_events', deleted: 0 }, { table: 'webhook_deliveries', deleted: 3 }, { table: 'audit_log', deleted: 12 }])
    expect(retentionSummary(r)).toBe('qb_sessions 6,412; analytics_events 0; webhook_deliveries 3; audit_log 12')
  })

  it('never deletes the hide / keep-hidden decisions /admin/show-review reads', async () => {
    await runRetention(fakeDb, now)
    const audit = st.deletes.find((d) => d.table === 'audit_log')!
    expect(audit.filters[1]).toBe('action not in ("show_review_kept_hidden","show_review_reopened","product_hidden","product_visibility_changed")')
    expect(RETENTION.filter((r) => r.keepActions).map((r) => r.table)).toEqual(['audit_log'])
  })

  it('one table failing does not stop the others', async () => {
    st.failTable = 'analytics_events'
    const r = await runRetention(fakeDb, now)
    expect(r.map((x) => x.deleted)).toEqual([6412, null, 3, 12])
    expect(retentionSummary(r)).toContain('analytics_events failed (timeout)')
  })
})

describe('/api/cron/backup runs the clean-up only after a good backup', () => {
  const call = () => GET(new NextRequest('http://x/api/cron/backup', { headers: { authorization: 'Bearer cron-secret' } }))

  it('good backup: cleans up and records it in the change history', async () => {
    const json = await (await call()).json()
    expect(json).toMatchObject({ ok: true, retention: 'qb_sessions 6,412; analytics_events 0; webhook_deliveries 3; audit_log 12' })
    expect(st.audits).toEqual([expect.objectContaining({ action: 'data_retention', new_value: 'qb_sessions 6,412; analytics_events 0; webhook_deliveries 3; audit_log 12' })])
  })

  it('failed or skipped backup: nothing is deleted', async () => {
    st.backup = 'failed'
    expect((await call()).status).toBe(500)
    st.backup = 'busy'
    await call()
    expect(st.deletes).toEqual([])
  })

  it('DATA_RETENTION=off: backup only', async () => {
    process.env.DATA_RETENTION = 'off'
    expect(await (await call()).json()).toMatchObject({ ok: true, retention: null })
    expect(st.deletes).toEqual([])
  })
})
