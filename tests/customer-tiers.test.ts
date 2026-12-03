import { beforeEach, describe, expect, it, vi } from 'vitest'
import { splitCustomerEmails } from '@/lib/customer-emails'

// ── Erply and Supabase fakes ──────────────────────────────────────────────────

const st = vi.hoisted(() => ({
  erplyGroups: new Map<number, number>(),        // customerID -> groupID, "in Erply"
  directory: [] as { customerID: number; groupID: number; email: string | null; name: string | null; company: string | null }[],
  rejectSave: new Set<number>(),
  saves: [] as { customerID: number; groupID: number }[],
  tables: {} as Record<string, Record<string, unknown>[]>,
  calls: [] as string[],
}))

vi.mock('../lib/erply', () => ({
  getErplyCustomerGroups: async () => [{ id: 19, name: 'Wholesale' }, { id: 21, name: 'Retail' }, { id: 22, name: 'Distribution-Chain' }, { id: 23, name: 'Exclusive' }, { id: 14, name: 'Default group' }],
  getErplyCustomerDirectory: async () => st.directory,
  saveErplyCustomerGroups: async (changes: { customerID: number; groupID: number }[]) => {
    st.calls.push('erply-save')
    const failed = new Map<number, string>()
    for (const c of changes) {
      st.saves.push(c)
      if (st.rejectSave.has(c.customerID)) failed.set(c.customerID, 'Erply 1011')
      else st.erplyGroups.set(c.customerID, c.groupID)
    }
    return failed
  },
  getErplyCustomerGroupIds: async (ids: number[]) => new Map(ids.filter((id) => st.erplyGroups.has(id)).map((id) => [id, st.erplyGroups.get(id)!])),
}))

type Row = Record<string, unknown>
function fakeDb() {
  const table = (t: string) => (st.tables[t] ??= [])
  return {
    from(t: string) {
      let filter: ((r: Row) => boolean) | null = null
      let op: { kind: 'update'; patch: Row } | { kind: 'delete' } | null = null
      const run = () => {
        const rows = table(t).filter((r) => !filter || filter(r))
        const o = op as { kind: 'update'; patch: Row } | { kind: 'delete' } | null
        if (o?.kind === 'update') rows.forEach((r) => Object.assign(r, o.patch))
        if (o?.kind === 'delete') st.tables[t] = table(t).filter((r) => !rows.includes(r))
        return { data: rows, error: null }
      }
      const b: Record<string, unknown> = {
        select: () => b,
        order: () => b,
        in: (col: string, vals: unknown[]) => { filter = (r) => vals.map(String).includes(String(r[col])); return b },
        range: async (a: number, z: number) => ({ data: table(t).slice(a, z + 1), error: null }),
        update: (patch: Row) => { op = { kind: 'update', patch }; return b },
        delete: () => { op = { kind: 'delete' }; return b },
        insert: async (rows: Row | Row[]) => { st.calls.push(`insert:${t}`); table(t).push(...([] as Row[]).concat(rows)); return { error: null } },
        upsert: async (rows: Row[], o: { onConflict: string }) => {
          st.calls.push(`upsert:${t}`)
          for (const r of rows) {
            const hit = table(t).find((x) => x[o.onConflict] === r[o.onConflict])
            if (hit) Object.assign(hit, r); else table(t).push({ ...r })
          }
          return { error: null }
        },
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
      }
      return b
    },
  }
}

const { buildEvidence, filterCustomers, refreshErplyCustomers, setCustomerTiers } = await import('../lib/customer-tiers')

const customer = (id: number, group: number, email: string | null, company = `Co ${id}`) => ({ customer_id: id, email, name: null, company, group_id: group, group_name: group === 19 ? 'Wholesale' : group === 21 ? 'Retail' : group === 14 ? 'Default group' : 'Exclusive', pulled_at: '2026-12-03T00:00:00Z' })

beforeEach(() => {
  st.erplyGroups = new Map([[1, 19], [2, 19], [3, 21]])
  st.directory = []
  st.rejectSave = new Set()
  st.saves = []
  st.calls = []
  st.tables = {
    erply_customers: [customer(1, 19, 'a@x.com;b@x.com'), customer(2, 19, 'c@y.com'), customer(3, 21, null)],
    customers: [{ email: 'b@x.com', price_tier_code: null, name: 'kept' }],
    audit_log: [],
  }
})

describe('splitCustomerEmails', () => {
  it('splits joined addresses, lowercases, dedupes, drops junk', () => {
    expect(splitCustomerEmails(' A@x.com; b@x.com,a@x.com  nope ')).toEqual(['a@x.com', 'b@x.com'])
    expect(splitCustomerEmails(null)).toEqual([])
  })
})

describe('buildEvidence / filterCustomers', () => {
  const rows = [customer(1, 19, 'a@x.com;B@x.com'), customer(2, 19, 'c@y.com'), customer(3, 21, null)]
  const ev = buildEvidence(rows, {
    qbEmails: new Set(['b@x.com']),
    orders: [{ customer_email: 'A@x.com', created_at: '2026-11-01' }, { customer_email: 'b@x.com', created_at: '2026-11-20' }],
    certs: [{ email: 'a@x.com', status: 'rejected' }, { email: 'b@x.com', status: 'verified' }],
    siteTiers: [{ email: 'b@x.com', price_tier_code: 'wholesale' }],
    lyUsaCustomerIds: new Set(['2']),
  })

  it('matches on every address in the email field', () => {
    expect(ev.get(1)).toEqual({ inQuickBooks: true, orders: 2, lastOrderAt: '2026-11-20', cert: 'verified', siteTier: 'wholesale', onLyUsa: false })
    expect(ev.get(2)).toMatchObject({ inQuickBooks: false, orders: 0, onLyUsa: true })
  })

  it('filters by tier, search text and evidence', () => {
    expect(filterCustomers(rows, ev, { tier: 'Retail' }).map((r) => r.customer_id)).toEqual([3])
    expect(filterCustomers(rows, ev, { q: 'C@Y' }).map((r) => r.customer_id)).toEqual([2])
    expect(filterCustomers(rows, ev, { has: 'quickbooks' }).map((r) => r.customer_id)).toEqual([1])
    expect(filterCustomers(rows, ev, { has: 'none' }).map((r) => r.customer_id)).toEqual([3])
    expect(filterCustomers([...rows, customer(4, 14, null)], ev, { tier: 'other' }).map((r) => r.customer_id)).toEqual([4])
  })
})

describe('setCustomerTiers', () => {
  it('audits, writes Erply, reads back, then updates the copy and the lyusa.app tier', async () => {
    const res = await setCustomerTiers(fakeDb() as never, [1, 2], 'Exclusive', 'owner@example.com')
    expect(res).toEqual({ changed: 2, unchanged: 0, siteTiersSet: 3, failed: [] })
    expect(st.calls.indexOf('insert:audit_log')).toBeLessThan(st.calls.indexOf('erply-save'))
    expect(st.tables.audit_log.map((a) => [a.entity_id, a.old_value, a.new_value])).toEqual([['1', 'Wholesale', 'Exclusive'], ['2', 'Wholesale', 'Exclusive']])
    expect(st.tables.erply_customers.find((r) => r.customer_id === 1)).toMatchObject({ group_id: 23, group_name: 'Exclusive' })
    // One lyusa.app row per address; an existing row keeps its other fields.
    expect(st.tables.customers).toEqual([
      { email: 'b@x.com', price_tier_code: 'exclusive', name: 'kept' },
      { email: 'a@x.com', price_tier_code: 'exclusive' },
      { email: 'c@y.com', price_tier_code: 'exclusive' },
    ])
  })

  it('leaves customers already in the tier alone in Erply but still sets lyusa.app', async () => {
    const res = await setCustomerTiers(fakeDb() as never, [1], 'Wholesale', 'owner@example.com')
    expect(res).toMatchObject({ changed: 0, unchanged: 1, siteTiersSet: 2 })
    expect(st.saves).toEqual([])
    expect(st.tables.audit_log).toEqual([])
  })

  it('a customer Erply rejects is reported and gets nothing here', async () => {
    st.rejectSave.add(2)
    const res = await setCustomerTiers(fakeDb() as never, [1, 2], 'Retail', 'owner@example.com')
    expect(res.changed).toBe(1)
    expect(res.failed).toEqual([{ customerId: 2, error: 'Erply 1011' }])
    expect(st.tables.erply_customers.find((r) => r.customer_id === 2)).toMatchObject({ group_id: 19 })
    expect(st.tables.customers.some((c) => c.email === 'c@y.com')).toBe(false)
  })

  it('reports ids it does not know, and refuses more than MAX_SET', async () => {
    const res = await setCustomerTiers(fakeDb() as never, [99], 'Retail', 'x')
    expect(res.failed[0]).toMatchObject({ customerId: 99 })
    await expect(setCustomerTiers(fakeDb() as never, Array.from({ length: 501 }, (_, i) => i + 1), 'Retail', 'x')).rejects.toThrow(/At most 500/)
  })
})

describe('refreshErplyCustomers', () => {
  it('copies every Erply customer with its group name, and drops ones Erply no longer has', async () => {
    st.directory = [{ customerID: 1, groupID: 23, email: 'a@x.com', name: 'A', company: null }, { customerID: 5, groupID: 14, email: null, name: null, company: 'New' }]
    const res = await refreshErplyCustomers(fakeDb() as never)
    expect(res).toEqual({ pulled: 2, removed: 2 })
    expect(st.tables.erply_customers.map((r) => [r.customer_id, r.group_name])).toEqual([[1, 'Exclusive'], [5, 'Default group']])
  })

  it('refuses an empty read', async () => {
    await expect(refreshErplyCustomers(fakeDb() as never)).rejects.toThrow(/no customers/)
    expect(st.tables.erply_customers).toHaveLength(3)
  })
})
