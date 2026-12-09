import { describe, expect, it } from 'vitest'
import { dueCustomers, dueInfo, loadDue, DUE_FACTOR, LOST_FACTOR, MAX_GAP_DAYS, type CadenceRow } from '../lib/due-to-reorder'
import { repActivity } from '../lib/rep-activity'

// "Due to reorder" for reps (lib/due-to-reorder.ts).

const now = new Date('2026-12-09T12:00:00Z')
const ago = (n: number) => new Date(now.getTime() - n * 864e5).toISOString().slice(0, 10)
const row = (gap: number, lastDaysAgo: number, extra: Partial<CadenceRow> = {}): CadenceRow => ({
  customer_list_id: 'c1', product_id: 'p1', purchases: 4, median_gap_days: gap, last_date: ago(lastDaysAgo), ...extra,
})

describe('dueInfo', () => {
  it(`due after ${DUE_FACTOR} x the usual gap, not after ${LOST_FACTOR} x`, () => {
    expect(dueInfo(row(30, 37), now)).toMatchObject({ due: false, daysSince: 37 }) // 1.23x
    expect(dueInfo(row(30, 38), now)).toMatchObject({ due: true, daysSince: 38 })  // 1.27x
    expect(dueInfo(row(30, 90), now).due).toBe(true)                               // 3.0x: still due
    expect(dueInfo(row(30, 91), now).due).toBe(false)                              // past 3x: likely lost
  })
  it(`gaps over ${MAX_GAP_DAYS} days (seasonal) and broken gaps are never due`, () => {
    expect(dueInfo(row(MAX_GAP_DAYS + 1, 200), now).due).toBe(false)
    expect(dueInfo(row(MAX_GAP_DAYS, 200), now).due).toBe(true)
    expect(dueInfo(row(0, 10), now).due).toBe(false)
  })
})

describe('dueCustomers', () => {
  it('customers with due items, most first, with the first three names', () => {
    const item = (name: string) => ({ productId: name, sku: name, name, imageUrl: null, purchases: 3, gapDays: 30, lastDate: ago(50), daysSince: 50, lateness: 1.6 })
    const byCustomer = new Map([['a', [item('Bow'), item('Ribbon'), item('Tape'), item('Box')]], ['b', [item('Vase')]]])
    expect(dueCustomers([{ listId: 'b', companyName: 'Bee Shop', fullName: 'B' }, { listId: 'a', companyName: null, fullName: 'Ace Gifts' }, { listId: 'z', companyName: 'None', fullName: 'Z' }], byCustomer)).toEqual([
      { listId: 'a', name: 'Ace Gifts', count: 4, top: ['Bow', 'Ribbon', 'Tape'] },
      { listId: 'b', name: 'Bee Shop', count: 1, top: ['Vase'] },
    ])
  })
})

describe('loadDue', () => {
  function fakeDb(cadence: CadenceRow[] | null, products: Record<string, unknown>[]) {
    const from = (table: string) => {
      const filters: ((r: Record<string, unknown>) => boolean)[] = []
      const b: Record<string, unknown> = {
        select: () => b, order: () => b, range: () => b,
        in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return b },
        eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
        then: (res: (v: unknown) => void) => {
          if (table === 'customer_item_cadence' && cadence === null) return res({ data: null, error: { code: 'PGRST205' } })
          const rows = (table === 'customer_item_cadence' ? cadence! : products) as Record<string, unknown>[]
          res({ data: rows.filter((r) => filters.every((f) => f(r))), error: null })
        },
      }
      return b
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { from } as any
  }
  const prod = (id: string, extra: Record<string, unknown> = {}) => ({ id, sku: id.toUpperCase(), name: `Item ${id}`, image_url: null, is_active: true, manually_hidden: false, ...extra })

  it('only due items on visible products, most overdue first, for the asked customers', async () => {
    const d = await loadDue(
      fakeDb(
        [row(30, 80, { product_id: 'late' }), row(30, 40, { product_id: 'little' }), row(30, 10, { product_id: 'fine' }), row(30, 60, { product_id: 'hidden' }), row(30, 60, { customer_list_id: 'other', product_id: 'late' })],
        [prod('late'), prod('little'), prod('fine'), prod('hidden', { manually_hidden: true })],
      ),
      ['c1'],
      now,
    )
    expect(d.ready).toBe(true)
    expect(d.byCustomer.get('c1')!.map((i) => [i.productId, i.daysSince])).toEqual([['late', 80], ['little', 40]])
    expect(d.byCustomer.has('other')).toBe(false)
  })

  it('before migration 0115: not ready, nothing due, never throws', async () => {
    expect(await loadDue(fakeDb(null, []), ['c1'], now)).toEqual({ ready: false, byCustomer: new Map() })
  })
})

describe('Rep activity due column', () => {
  it('counts each rep’s customers with at least one item due', () => {
    const { rows } = repActivity({
      customers: [{ listId: 'a', rep: 'ann@x.co' }, { listId: 'b', rep: 'ann@x.co' }, { listId: 'c', rep: 'bo@x.co' }],
      activity: new Map(),
      calls: [],
      latestCall: new Map(),
      saved: [],
      repLogins: ['ann@x.co', 'bo@x.co'],
      dueCount: new Map([['a', 3], ['c', 0]]),
      quietDays: 60,
      now,
    })
    expect(rows.map((r) => [r.rep, r.dueCustomers])).toEqual([['ann@x.co', 1], ['bo@x.co', 0]])
  })
})
