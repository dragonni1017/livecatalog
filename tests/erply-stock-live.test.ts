import { beforeEach, describe, expect, it, vi } from 'vitest'

// Fakes: the stock read/sync, and a db whose two RPCs follow migration 0090's rules.
const st = vi.hoisted(() => ({
  lock: null as null | { locked_until: number | null; pending: boolean; last_started_at: number | null },
  rpcBroken: false,
  syncCalls: 0,
  syncFails: false,
  runs: [] as Record<string, unknown>[],
  now: 1_000_000_000,
}))

vi.mock('../lib/erply', () => ({ getErplyStock: async () => [{ sku: 'A', stockQty: 5 }] }))
vi.mock('../lib/product-sync', () => ({
  syncStockFromErply: async () => {
    st.syncCalls++
    if (st.syncFails) throw new Error('Erply HTTP 503')
    return { processed: 1, changed: 1, skippedNoMatch: 0, skippedUncounted: 0, errors: [] }
  },
}))
vi.mock('../lib/low-stock-alert', () => ({ checkLowStockAndNotify: async () => ({}) }))

function db() {
  return {
    rpc: async (fn: string, a: { p_name: string; p_lock_seconds?: number; p_min_gap_seconds?: number }) => {
      if (st.rpcBroken) return { data: null, error: { message: 'Could not find the function public.request_job_run' } }
      st.lock ??= { locked_until: null, pending: false, last_started_at: null }
      const l = st.lock
      if (fn === 'finish_job_run') { l.locked_until = null; return { data: null, error: null } }
      const free = l.locked_until == null || l.locked_until < st.now
      const gapOk = l.last_started_at == null || l.last_started_at <= st.now - a.p_min_gap_seconds! * 1000
      if (free && gapOk) { Object.assign(l, { locked_until: st.now + a.p_lock_seconds! * 1000, pending: false, last_started_at: st.now }); return { data: 'run', error: null } }
      l.pending = true
      return { data: 'queued', error: null }
    },
    from: (t: string) => ({
      insert: async (row: Record<string, unknown>) => { if (t === 'job_runs') st.runs.push(row); return { error: null } },
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: st.lock ? { pending: st.lock.pending } : null }) }) }),
    }),
  } as never
}

const live = await import('../lib/erply-stock-live')

beforeEach(() => {
  st.lock = null; st.rpcBroken = false; st.syncCalls = 0; st.syncFails = false; st.runs = []; st.now = 1_000_000_000
})

describe('requestLiveStockSync', () => {
  it('runs when free, records it, and releases the lock', async () => {
    expect(await live.requestLiveStockSync(db(), 'Erply webhook', { payload: { keys: ['table'] } })).toBe('ran')
    expect(st.syncCalls).toBe(1)
    expect(st.runs[0]).toMatchObject({ job: 'erply_stock_live', status: 'ok' })
    expect(st.lock!.locked_until).toBeNull()
  })

  it('a second call within 3 minutes is queued, not run and not dropped', async () => {
    await live.requestLiveStockSync(db(), 'Erply webhook')
    st.now += 60_000
    expect(await live.requestLiveStockSync(db(), 'Erply webhook')).toBe('queued')
    expect(st.syncCalls).toBe(1)
    expect(st.lock!.pending).toBe(true)
  })

  it('the Web Connector runs a pending request once the gap has passed', async () => {
    expect(await live.runPendingLiveStockSync(db())).toBe('none')
    await live.requestLiveStockSync(db(), 'Erply webhook')
    st.now += 60_000
    await live.requestLiveStockSync(db(), 'Erply webhook') // queued -> pending
    st.now += 3 * 60_000
    expect(await live.runPendingLiveStockSync(db())).toBe('ran')
    expect(st.syncCalls).toBe(2)
    expect(st.lock!.pending).toBe(false)
  })

  it('a failed sync is recorded and still releases the lock', async () => {
    st.syncFails = true
    expect(await live.requestLiveStockSync(db(), 'Erply webhook')).toBe('failed')
    expect(st.runs[0]).toMatchObject({ status: 'error' })
    expect(String(st.runs[0].message)).toMatch(/503/)
    expect(st.lock!.locked_until).toBeNull()
  })
})

describe('withStockSyncLock (the nightly sync)', () => {
  it('does not run while a webhook run holds the lock, then runs once it is free', async () => {
    st.lock = { locked_until: st.now + 60_000, pending: false, last_started_at: st.now }
    const fn = vi.fn(async () => 'synced')
    expect(await live.withStockSyncLock(db(), fn, 0)).toBeNull()
    expect(fn).not.toHaveBeenCalled()
    st.lock.locked_until = null
    expect(await live.withStockSyncLock(db(), fn, 0)).toBe('synced')
    expect(st.lock.locked_until).toBeNull()
  })

  it('ignores the min gap: the nightly run always goes', async () => {
    await live.requestLiveStockSync(db(), 'Erply webhook')
    st.now += 1_000
    expect(await live.withStockSyncLock(db(), async () => 'synced', 0)).toBe('synced')
  })

  it('runs unlocked, as before, when the lock table is missing (0090 not applied)', async () => {
    st.rpcBroken = true
    expect(await live.withStockSyncLock(db(), async () => 'synced', 0)).toBe('synced')
  })
})

describe('payloadShape', () => {
  it('keeps key names only, never values', () => {
    expect(live.payloadShape({ table: 'salesDocument', rows: [{ id: 5, total: 9.5 }], secret: 'x' })).toEqual({ keys: ['table', 'rows', 'secret'], rowKeys: ['id', 'total'] })
    expect(live.payloadShape(null)).toEqual({ keys: [] })
  })
})
