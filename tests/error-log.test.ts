import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  captureRequestError,
  errorLogEnabled,
  fingerprintOf,
  installConsoleCapture,
  isNoise,
  recordError,
  setErrorLogRpc,
} from '@/lib/error-log'
import { groupErrors, type ErrorLogRow } from '@/lib/error-log-db'

let calls: Record<string, unknown>[] = []
const okRpc = async (_fn: string, args: Record<string, unknown>) => { calls.push(args); return { error: null } }

beforeEach(() => {
  calls = []
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.stubEnv('ERROR_LOG_ENABLED', '')
  setErrorLogRpc(okRpc)
})
afterEach(() => {
  vi.unstubAllEnvs()
  setErrorLogRpc(null)
})

describe('errorLogEnabled', () => {
  it('is on only for the production deployment unless forced', () => {
    expect(errorLogEnabled({ VERCEL_ENV: 'production' })).toBe(true)
    expect(errorLogEnabled({ VERCEL_ENV: 'preview' })).toBe(false)
    expect(errorLogEnabled({})).toBe(false) // local next dev / next start
    expect(errorLogEnabled({ ERROR_LOG_ENABLED: '1' })).toBe(true)
    expect(errorLogEnabled({ VERCEL_ENV: 'production', ERROR_LOG_ENABLED: '0' })).toBe(false)
  })
})

describe('recordError', () => {
  it('writes a scrubbed entry with a stable fingerprint', async () => {
    await recordError({ source: 'console', route: '/order/ORD-1?t=secret123456', message: 'failed for a@b.com', detail: 'Bearer abc.def' })
    expect(calls).toHaveLength(1)
    const c = calls[0]
    expect(c.p_route).toBe('/order/ORD-1')
    expect(c.p_message).toBe('failed for [email]')
    expect(c.p_detail).toBe('Bearer [redacted]')
    expect(c.p_fingerprint).toBe(fingerprintOf({ source: 'console', route: '/order/ORD-1', message: 'failed for [email]' }))
  })

  it('folds a burst of the same error into one write with a count', async () => {
    const t = 1_000_000
    await recordError({ source: 'job', route: 'sync', message: 'boom 1' }, t)
    await recordError({ source: 'job', route: 'sync', message: 'boom 2' }, t + 1000) // same after normalizing
    await recordError({ source: 'job', route: 'sync', message: 'boom 3' }, t + 2000)
    expect(calls).toHaveLength(1)
    await recordError({ source: 'job', route: 'sync', message: 'boom 4' }, t + 11_000)
    expect(calls).toHaveLength(2)
    expect(calls[1].p_count).toBe(3) // this one + the 2 folded
  })

  it('never throws when the database fails, and backs off', async () => {
    let n = 0
    setErrorLogRpc(async () => { n++; throw new Error('db down') })
    await expect(recordError({ source: 'job', message: 'x' })).resolves.toBeUndefined()
    await recordError({ source: 'job', message: 'different y' })
    expect(n).toBe(1) // backed off after the failure
  })

  it('backs off quietly when the table/function is missing (migration not applied)', async () => {
    let n = 0
    setErrorLogRpc(async () => { n++; return { error: { code: 'PGRST202', message: 'Could not find the function' } } })
    await recordError({ source: 'job', message: 'a' })
    await recordError({ source: 'job', message: 'b' })
    expect(n).toBe(1)
  })

  it('does nothing outside production', async () => {
    vi.stubEnv('VERCEL_ENV', '')
    await recordError({ source: 'job', message: 'x' })
    expect(calls).toEqual([])
  })
})

describe('captureRequestError (onRequestError)', () => {
  it('skips Next.js control flow (redirect, notFound)', async () => {
    expect(isNoise(Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' }))).toBe(true)
    expect(isNoise(Object.assign(new Error('x'), { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' }))).toBe(true)
    await captureRequestError(Object.assign(new Error('NEXT_NOT_FOUND'), { digest: 'NEXT_NOT_FOUND' }), { path: '/x', method: 'GET' }, {})
    expect(calls).toEqual([])
  })

  it('records a real crash with route, method and context', async () => {
    await captureRequestError(new TypeError('Cannot read properties of undefined'), { path: '/product/p1?t=tok123456789', method: 'GET' }, { routeType: 'render', routePath: '/(catalog)/product/[id]' })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ p_source: 'request', p_route: '/product/p1', p_method: 'GET', p_message: 'TypeError: Cannot read properties of undefined' })
    expect(String(calls[0].p_detail)).toContain('render · /(catalog)/product/[id]')
  })
})

describe('installConsoleCapture', () => {
  it('still prints, records "[tag] ..." errors with the tag as route, and never recurses', async () => {
    const printed: unknown[][] = []
    const orig = console.error
    console.error = (...a: unknown[]) => { printed.push(a) }
    try {
      installConsoleCapture()
      console.error('[orders] auto-assign failed:', new Error('timeout for x@y.com'))
      await new Promise((r) => setTimeout(r, 0))
      expect(printed).toHaveLength(1) // the original still ran
      expect(calls).toHaveLength(1)
      expect(calls[0]).toMatchObject({ p_source: 'console', p_route: 'orders' })
      expect(String(calls[0].p_message)).toContain('[email]')
    } finally {
      console.error = orig
    }
  })
})

describe('groupErrors', () => {
  const row = (fp: string, hour: string, o: Partial<ErrorLogRow> = {}): ErrorLogRow => ({
    fingerprint: fp, hour_bucket: hour, source: 'console', route: 'orders', method: null, message: `m ${fp}`, detail: null,
    count: 2, first_seen: hour, last_seen: hour, resolved_at: null, resolved_by: null, ...o,
  })
  it('sums hours per error, newest first; resolved only when every hour is', () => {
    const g = groupErrors([
      row('a', '2026-12-01T10:00:00Z'),
      row('a', '2026-12-02T10:00:00Z', { resolved_at: '2026-12-02T11:00:00Z' }),
      row('b', '2026-12-03T10:00:00Z', { resolved_at: '2026-12-03T11:00:00Z', resolved_by: 'boss' }),
    ])
    expect(g.map((x) => [x.fingerprint, x.total, x.hours, x.resolved])).toEqual([['b', 2, 1, true], ['a', 4, 2, false]])
    expect(g[1].first_seen).toBe('2026-12-01T10:00:00Z')
  })
})
