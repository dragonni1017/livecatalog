import { describe, expect, it } from 'vitest'
import { readPages } from '../lib/paged'
import { loadActivity, BULK_IDS } from '../lib/customer-activity'
import { pickCallNext } from '../lib/rep-summary'

// lib/paged.ts (parallel page reads), the bulk path of loadActivity, and the
// rep home page's "Call next" pick.

function pager(total: number, failAt?: number) {
  const calls: [number, number][] = []
  const page = async (from: number, to: number) => {
    calls.push([from, to])
    if (failAt !== undefined && from >= failAt) return { data: null, error: { message: 'boom' } }
    const n = Math.max(0, Math.min(to, total - 1) - from + 1)
    return { data: Array.from({ length: n }, (_, i) => from + i), error: null }
  }
  return { page, calls }
}

describe('readPages', () => {
  it('reads every row, several pages per round trip, stopping at the first short page', async () => {
    const p = pager(5018)
    const r = await readPages(p.page)
    expect(r.error).toBeNull()
    expect(r.rows.length).toBe(5018)
    expect(new Set(r.rows).size).toBe(5018)
    expect(p.calls.length).toBe(8) // two rounds of 4 pages instead of 6 one by one
  })
  it('exactly a multiple of the page size ends on the empty page after it', async () => {
    const r = await readPages(pager(4000).page)
    expect(r.rows.length).toBe(4000)
  })
  it('returns what it has and the error', async () => {
    const r = await readPages(pager(5018, 2000).page)
    expect([r.rows.length, r.error?.message]).toEqual([2000, 'boom'])
  })
  it('width 1 reads one page at a time', async () => {
    const p = pager(1500)
    await readPages(p.page, 1)
    expect(p.calls).toEqual([[0, 999], [1000, 1999]])
  })
})

describe('loadActivity, many customers', () => {
  it('reads every invoice once (no id lists) and keeps the ones asked for', async () => {
    const invoices = [
      { customer_list_id: 'A', txn_date: '2026-11-01', subtotal_cents: 100 },
      { customer_list_id: 'A', txn_date: '2026-10-01', subtotal_cents: 50 },
      { customer_list_id: 'ZZZ', txn_date: '2026-11-05', subtotal_cents: 999 },
    ]
    const used: string[] = []
    const q = (table: string) => {
      const b: Record<string, unknown> = {
        select: () => b, order: () => b,
        eq: () => b,
        in: () => { used.push('in'); return b },
        range: async (a: number) => ({ data: a === 0 ? invoices : [], error: null }),
        maybeSingle: async () => ({ data: table === 'qb_invoice_pull_state' ? { completed_at: '2026-12-08T00:00:00Z' } : null, error: null }),
      }
      return b
    }
    const ids = ['A', ...Array.from({ length: BULK_IDS }, (_, i) => `X${i}`)]
    const r = await loadActivity({ from: q }, ids)
    expect(used).toEqual([])
    expect([...r.byId]).toEqual([['A', { last: '2026-11-01', count: 2, totalCents: 150 }]])
  })
})

describe('Call next', () => {
  const now = new Date('2026-12-08T00:00:00Z')
  const c = (listId: string, o: Partial<{ companyName: string | null; fullName: string; phone: string | null }> = {}) => ({ listId, companyName: `Co ${listId}`, fullName: listId, phone: null, ...o })
  const activity = new Map([
    ['A', { last: '2026-09-01', count: 3, totalCents: 500000 }], // quiet, big
    ['B', { last: '2026-09-15', count: 2, totalCents: 900000 }], // quiet, bigger, but called recently
    ['C', { last: '2026-11-30', count: 9, totalCents: 2000000 }], // active
    ['D', { last: '2026-08-01', count: 1, totalCents: 10000 }], // quiet, small
  ])
  it('quiet 60+, not called recently, biggest buyers first', () => {
    const r = pickCallNext([c('A'), c('B'), c('C'), c('D'), c('E')], activity, (id) => id === 'B', 5, now)
    expect(r.map((x) => [x.listId, x.days])).toEqual([['A', 98], ['D', 129]])
  })
  it('honours the limit', () => {
    expect(pickCallNext([c('A'), c('D')], activity, () => false, 1, now).map((x) => x.listId)).toEqual(['A'])
  })
})
