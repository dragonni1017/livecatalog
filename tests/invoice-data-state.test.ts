import { describe, expect, it } from 'vitest'
import { invoiceDataState } from '../lib/invoice-data-state'

// A stand-in client: qb_invoice_pull_state returns `state`, qb_invoices the newest pulled_at.
function db(state: { status: string; completed_at: string | null } | null, lastPulled: string | null, fail = false) {
  const q = (result: unknown) => {
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'limit']) b[m] = () => b
    b.maybeSingle = async () => (fail ? { data: null, error: { message: 'down' } } : { data: result, error: null })
    return b
  }
  return { from: (t: string) => (t === 'qb_invoice_pull_state' ? q(state) : q(lastPulled ? { pulled_at: lastPulled } : null)) } as never
}

describe('invoiceDataState', () => {
  it('a finished pull: its time, not refreshing', async () => {
    expect(await invoiceDataState(db({ status: 'done', completed_at: '2026-12-22T10:00:00Z' }, '2026-12-22T09:59:00Z'))).toEqual({ asOf: '2026-12-22T10:00:00Z', refreshing: false })
  })
  it('a pull running now (completed time cleared): the previous invoices, refreshing', async () => {
    expect(await invoiceDataState(db({ status: 'requested', completed_at: null }, '2026-12-22T09:59:00Z'))).toEqual({ asOf: '2026-12-22T09:59:00Z', refreshing: true })
  })
  it('never pulled, or the state cannot be read: nothing yet', async () => {
    expect(await invoiceDataState(db({ status: 'requested', completed_at: null }, null))).toEqual({ asOf: null, refreshing: false })
    expect(await invoiceDataState(db(null, null, true))).toEqual({ asOf: null, refreshing: false })
  })
})
