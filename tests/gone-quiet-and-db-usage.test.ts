import { describe, expect, it } from 'vitest'
import { quietByCode, quietCsv, quietRows, NO_CODE } from '../lib/gone-quiet'
import { loadDbUsage, usageLevel, limitBytes, mb } from '../lib/db-usage'
import type { CustomerWithRep } from '../lib/customer-reps'
import type { CustomerActivity } from '../lib/customer-activity'

// /admin/gone-quiet (lib/gone-quiet.ts) and /admin/database (lib/db-usage.ts).

const now = new Date('2026-12-08T00:00:00Z')
const cust = (listId: string, o: Partial<CustomerWithRep> = {}): CustomerWithRep => ({
  listId, fullName: `Full ${listId}`, companyName: `Co ${listId}`, email: `${listId.toLowerCase()}@example.com`, phone: null, salesRep: 'JG', rep: null, source: null, ...o,
})
const act = (last: string, count: number, totalCents: number): CustomerActivity => ({ last, count, totalCents })
const customers = [
  cust('A', { salesRep: 'jg' }),               // quiet 98 days, big
  cust('B'),                                    // active
  cust('C', { salesRep: 'KY', rep: 'k@x.com' }), // quiet 70 days
  cust('D', { salesRep: null }),                // quiet 200 days, no code
  cust('E'),                                    // no invoices at all
]
const activity = new Map<string, CustomerActivity>([
  ['A', act('2026-09-01', 4, 500000)],
  ['B', act('2026-11-30', 9, 900000)],
  ['C', act('2026-09-29', 2, 120000)],
  ['D', act('2026-05-22', 1, 5000)],
])

describe('gone quiet', () => {
  it('lists buyers with no invoice for 60+ days, biggest first; no-invoice customers are not "quiet"', () => {
    expect(quietRows(customers, activity, { days: 60 }, now).map((r) => [r.listId, r.code, r.days])).toEqual([['A', 'JG', 98], ['C', 'KY', 70], ['D', NO_CODE, 200]])
    expect(quietRows(customers, activity, { days: 90 }, now).map((r) => r.listId)).toEqual(['A', 'D'])
  })
  it('filters by code and search', () => {
    expect(quietRows(customers, activity, { days: 60, code: 'KY' }, now).map((r) => r.listId)).toEqual(['C'])
    expect(quietRows(customers, activity, { days: 60, q: 'd@example' }, now).map((r) => r.listId)).toEqual(['D'])
  })
  it('summarises by code with who the customers go to now', () => {
    expect(quietByCode(customers, activity, 60, now)).toEqual([
      { code: 'JG', rep: null, buyers: 2, quiet: 1, quietCents: 500000 },
      { code: 'KY', rep: 'k@x.com', buyers: 1, quiet: 1, quietCents: 120000 },
      { code: NO_CODE, rep: null, buyers: 1, quiet: 1, quietCents: 5000 },
    ])
  })
  it('CSV for Excel: quoted commas, defused formulas, dollars', () => {
    const csv = quietCsv([{ ...quietRows(customers, activity, { days: 60 }, now)[0], name: 'Shop, Inc', email: '=cmd' }])
    const line = csv.split('\r\n')[1]
    expect(line.startsWith('"Shop, Inc",JG,,2026-09-01,98,4,5000.00,\'=cmd,,A')).toBe(true)
  })
})

describe('database size', () => {
  const rpc = (data: unknown, error: unknown = null) => ({ rpc: async () => ({ data, error }) })
  it('reads db_usage() against the 500 MB free plan, with a level', async () => {
    const u = await loadDbUsage(rpc({ database_bytes: 87_500_000, tables: [{ name: 'audit_log', bytes: 30_000_000 }, { name: 1, bytes: 'x' }] }), {})
    expect(u).toEqual({ databaseBytes: 87_500_000, tables: [{ name: 'audit_log', bytes: 30_000_000 }], limitBytes: 500_000_000, percent: 17.5, level: 'ok' })
  })
  it('warns from 80%, full from 95%; DB_SIZE_LIMIT_MB overrides the limit', async () => {
    expect([usageLevel(79.9), usageLevel(80), usageLevel(95)]).toEqual(['ok', 'warn', 'full'])
    expect(limitBytes({ DB_SIZE_LIMIT_MB: '8000' })).toBe(8_000_000_000)
    expect(limitBytes({ DB_SIZE_LIMIT_MB: 'nope' })).toBe(500_000_000)
    expect((await loadDbUsage(rpc({ database_bytes: 450_000_000, tables: [] }), {}))?.level).toBe('warn')
  })
  it('null before migration 0106 or on any error, never throws', async () => {
    expect(await loadDbUsage(rpc(null, { code: 'PGRST202', message: 'Could not find the function public.db_usage' }), {})).toBeNull()
    expect(await loadDbUsage({ rpc: async () => { throw new Error('down') } }, {})).toBeNull()
  })
  it('formats sizes', () => {
    expect([mb(1_250_000), mb(87_500_000)]).toEqual(['1.3 MB', '88 MB'])
  })
})
