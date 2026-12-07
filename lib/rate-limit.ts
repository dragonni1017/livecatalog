import { createHmac, createHash } from 'crypto'
import type { NextRequest } from 'next/server'

// Fixed-window rate limits for the public API routes.
//
// Shared limiters count in the database (migration 0097, hit_rate_limit()), so
// every server instance sees the same count: Fluid Compute runs several
// instances, and per-instance memory let a client get N x the limit. If the
// database call fails, times out, or the function doesn't exist yet (migration
// not applied), the limiter falls back to the old per-instance memory count:
// it fails OPEN to memory, never blocks a customer because of a DB hiccup, and
// never throws.
//
// `shared: false` keeps a limiter in memory only, for high-volume endpoints
// where an extra DB round trip per request isn't worth it (analytics events,
// price lookups) and a per-instance cap is enough.
//
// Keys stored in the database are '<name>:<hmac of the client key>', so no raw
// IP address is kept.

interface Window {
  count: number
  resetAt: number
}

export interface MemoryLimiter {
  /** true = allowed. false = over the limit for this window. */
  hit(key: string, now?: number): boolean
}

/** The per-instance fixed-window count (also the fallback for shared limiters). */
export function createMemoryLimiter(opts: { limit: number; windowMs: number; maxKeys?: number }): MemoryLimiter {
  const { limit, windowMs, maxKeys = 10_000 } = opts
  const windows = new Map<string, Window>()

  return {
    hit(key, now = Date.now()) {
      const w = windows.get(key)
      if (!w || now >= w.resetAt) {
        // Bound memory: when full, drop expired windows first, and if still
        // full, the oldest entry (Map keeps insertion order).
        if (!w && windows.size >= maxKeys) {
          for (const [k, v] of windows) if (now >= v.resetAt) windows.delete(k)
          if (windows.size >= maxKeys) windows.delete(windows.keys().next().value as string)
        }
        windows.set(key, { count: 1, resetAt: now + windowMs })
        return true
      }
      w.count++
      return w.count <= limit
    },
  }
}

export interface RateLimiter {
  /** true = allowed. false = over the limit for this window. Never throws. */
  hit(key: string): Promise<boolean>
}

const DB_TIMEOUT_MS = 1500
// After the database says the function doesn't exist (migration 0097 not
// applied), stop asking for a while instead of paying a round trip per hit.
const MISSING_FN_BACKOFF_MS = 5 * 60_000
let dbUnavailableUntil = 0

/** Test hook: forget a remembered "function missing". */
export function resetRateLimitState(): void {
  dbUnavailableUntil = 0
}

/** '<name>:<hmac(key)>': namespaced per limiter, no raw IP in the table. */
export function storedKey(name: string, key: string): string {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY
  const digest = secret
    ? createHmac('sha256', secret).update(key).digest('hex')
    : createHash('sha256').update(key).digest('hex')
  return `${name}:${digest.slice(0, 32)}`
}

async function dbHit(name: string, key: string, limit: number, windowMs: number): Promise<boolean | null> {
  if (Date.now() < dbUnavailableUntil) return null
  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const { data, error } = await getAdminClient()
      .rpc('hit_rate_limit', { p_key: storedKey(name, key), p_limit: limit, p_window_seconds: Math.max(1, Math.ceil(windowMs / 1000)) })
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS))
    if (error) {
      // PGRST202: no such function in the schema cache (0097 not applied).
      if (error.code === 'PGRST202' || /hit_rate_limit/.test(error.message ?? '')) dbUnavailableUntil = Date.now() + MISSING_FN_BACKOFF_MS
      return null
    }
    return typeof data === 'boolean' ? data : null
  } catch {
    return null
  }
}

export function createRateLimiter(opts: {
  /** Namespace for the shared count, e.g. 'orders'. Unique per limiter. */
  name: string
  limit: number
  windowMs: number
  /** false = per-instance memory only (high-volume endpoints). Default true. */
  shared?: boolean
  maxKeys?: number
}): RateLimiter {
  const { name, limit, windowMs, shared = true } = opts
  const memory = createMemoryLimiter(opts)
  return {
    async hit(key) {
      if (shared) {
        const allowed = await dbHit(name, key, limit, windowMs)
        if (allowed !== null) return allowed
      }
      return memory.hit(key)
    },
  }
}

/** The caller's IP as Vercel reports it, or 'unknown'. */
export function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwarded || request.headers.get('x-real-ip')?.trim() || 'unknown'
}
