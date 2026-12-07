import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

// lib/rate-limit.ts: the per-instance memory window, and shared limiters that
// count in the database (migration 0097) and fall back to memory when the
// database can't answer.

const db = vi.hoisted(() => ({
  calls: [] as { fn: string; args: Record<string, unknown> }[],
  // What the next rpc returns: a value, an error, or a thrown error.
  respond: (() => ({ data: true, error: null })) as () => { data: unknown; error: { code?: string; message: string } | null },
  throwOnClient: false,
}))
vi.mock('../lib/supabase', () => ({
  getAdminClient: () => {
    if (db.throwOnClient) throw new Error('supabaseUrl is required')
    return {
      rpc: (fn: string, args: Record<string, unknown>) => {
        db.calls.push({ fn, args })
        return { abortSignal: async () => db.respond() }
      },
    }
  },
}))

import { clientIp, createMemoryLimiter, createRateLimiter, resetRateLimitState, storedKey } from '../lib/rate-limit'

beforeEach(() => {
  db.calls = []
  db.respond = () => ({ data: true, error: null })
  db.throwOnClient = false
  resetRateLimitState()
})

describe('createMemoryLimiter', () => {
  it('allows `limit` hits per window, then blocks until the window resets', () => {
    const rl = createMemoryLimiter({ limit: 3, windowMs: 1000 })
    const t = 1_000_000
    expect([rl.hit('a', t), rl.hit('a', t + 1), rl.hit('a', t + 2)]).toEqual([true, true, true])
    expect(rl.hit('a', t + 3)).toBe(false)
    expect(rl.hit('a', t + 999)).toBe(false)
    expect(rl.hit('a', t + 1000)).toBe(true)
  })

  it('counts each key separately', () => {
    const rl = createMemoryLimiter({ limit: 1, windowMs: 1000 })
    expect(rl.hit('a', 0)).toBe(true)
    expect(rl.hit('a', 1)).toBe(false)
    expect(rl.hit('b', 1)).toBe(true)
  })

  it('stays bounded in memory', () => {
    const rl = createMemoryLimiter({ limit: 1, windowMs: 60_000, maxKeys: 100 })
    for (let i = 0; i < 10_000; i++) rl.hit(`ip-${i}`, 0)
    // The newest key is still tracked, so its second hit is blocked.
    expect(rl.hit('ip-9999', 1)).toBe(false)
  })
})

describe('createRateLimiter (shared)', () => {
  it('asks the database with a namespaced, hashed key and the window in seconds', async () => {
    const rl = createRateLimiter({ name: 'orders', limit: 10, windowMs: 15 * 60_000 })
    expect(await rl.hit('203.0.113.5')).toBe(true)
    expect(db.calls).toHaveLength(1)
    const { fn, args } = db.calls[0]
    expect(fn).toBe('hit_rate_limit')
    expect(args).toMatchObject({ p_limit: 10, p_window_seconds: 900 })
    expect(args.p_key).toMatch(/^orders:[0-9a-f]{32}$/)
    expect(String(args.p_key)).not.toContain('203.0.113.5') // no raw IP stored
  })

  it('obeys the database: false means blocked, even if this instance never saw the client', async () => {
    db.respond = () => ({ data: false, error: null })
    const rl = createRateLimiter({ name: 'orders', limit: 10, windowMs: 60_000 })
    expect(await rl.hit('1.2.3.4')).toBe(false)
  })

  it('falls back to the memory count when the database errors, and never throws', async () => {
    db.respond = () => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } })
    const rl = createRateLimiter({ name: 'x', limit: 2, windowMs: 60_000 })
    expect([await rl.hit('k'), await rl.hit('k'), await rl.hit('k')]).toEqual([true, true, false])
  })

  it('falls back when the client itself throws (e.g. no env)', async () => {
    db.throwOnClient = true
    const rl = createRateLimiter({ name: 'x', limit: 1, windowMs: 60_000 })
    expect([await rl.hit('k'), await rl.hit('k')]).toEqual([true, false])
  })

  it('stops asking for a while once the function is missing (migration not applied)', async () => {
    db.respond = () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.hit_rate_limit' } })
    const rl = createRateLimiter({ name: 'x', limit: 5, windowMs: 60_000 })
    await rl.hit('k')
    await rl.hit('k')
    expect(db.calls).toHaveLength(1)
  })

  it('a memory-only limiter never touches the database', async () => {
    const rl = createRateLimiter({ name: 'track', limit: 1, windowMs: 60_000, shared: false })
    expect([await rl.hit('k'), await rl.hit('k')]).toEqual([true, false])
    expect(db.calls).toHaveLength(0)
  })

  it('keys are per limiter: the same client gets different rows in different limiters', () => {
    expect(storedKey('orders', '1.2.3.4')).not.toBe(storedKey('returns', '1.2.3.4'))
    expect(storedKey('orders', '1.2.3.4').split(':')[1]).toBe(storedKey('returns', '1.2.3.4').split(':')[1])
  })
})

describe('clientIp', () => {
  const req = (h: Record<string, string>) => new Request('https://x/api/track', { headers: h }) as unknown as NextRequest
  it('takes the first x-forwarded-for hop, then x-real-ip, then unknown', () => {
    expect(clientIp(req({ 'x-forwarded-for': '203.0.113.5, 10.0.0.1' }))).toBe('203.0.113.5')
    expect(clientIp(req({ 'x-real-ip': '198.51.100.7' }))).toBe('198.51.100.7')
    expect(clientIp(req({}))).toBe('unknown')
  })
})
