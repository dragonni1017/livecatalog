import { createHash } from 'crypto'
import { format } from 'util'
import { normalizeForFingerprint, scrub, truncate } from '@/lib/error-scrub'

// Server error log (migration 0096, /admin/errors). Vercel Hobby keeps runtime
// logs for an hour; this keeps errors for 90 days. Fed from instrumentation.ts:
//   - onRequestError -> captureRequestError (errors a route didn't catch)
//   - console.error  -> installConsoleCapture (most routes catch their errors
//                       and console.error them; this records those too)
//   - logServerError -> for jobs that want an explicit entry
// Rules: never throws, never blocks long, never stores secrets or personal
// data (lib/error-scrub.ts), and only the production deployment writes:
// local runs share the live database and must not fill it with dev noise.

export type ErrorSource = 'request' | 'console' | 'job'

export interface ErrorEntry {
  source: ErrorSource
  route?: string | null
  method?: string | null
  message: string
  detail?: string | null
}

type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ error: { code?: string; message: string } | null }>

const THROTTLE_MS = 10_000
const MISSING_TABLE_BACKOFF_MS = 10 * 60_000

const state = {
  disabledUntil: 0,
  lastSent: new Map<string, number>(),
  pending: new Map<string, number>(),
  rpc: null as Rpc | null,
}

/** Whether this deployment records errors. Overridable for tests. */
export function errorLogEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.ERROR_LOG_ENABLED === '0') return false
  if (env.ERROR_LOG_ENABLED === '1') return true
  return env.VERCEL_ENV === 'production'
}

/** Tests inject a fake; production lazily uses the secret-key client. */
export function setErrorLogRpc(rpc: Rpc | null): void {
  state.rpc = rpc
  state.disabledUntil = 0
  state.lastSent.clear()
  state.pending.clear()
}

async function getRpc(): Promise<Rpc> {
  if (state.rpc) return state.rpc
  const { getAdminClient } = await import('@/lib/supabase')
  const db = getAdminClient()
  state.rpc = (fn, args) => db.rpc(fn, args)
  return state.rpc
}

/** Path without its query string, scrubbed. */
function cleanRoute(route: string | null | undefined): string | null {
  if (!route) return null
  return truncate(scrub(route.split('?')[0]), 300)
}

export function fingerprintOf(e: Pick<ErrorEntry, 'source' | 'route' | 'message'>): string {
  const key = `${e.source}|${normalizeForFingerprint(e.route ?? '')}|${normalizeForFingerprint(e.message)}`
  return createHash('sha1').update(key).digest('hex').slice(0, 20)
}

/**
 * Records one error. Never throws. Repeats of the same error within 10 s on
 * this instance are folded into the next write's count, so a crash loop can't
 * flood the database; the table also groups per hour (log_error()).
 */
export async function recordError(entry: ErrorEntry, now = Date.now()): Promise<void> {
  try {
    if (!errorLogEnabled() || now < state.disabledUntil) return
    const message = truncate(scrub(entry.message || '(no message)'), 2000)!
    const route = cleanRoute(entry.route)
    const fingerprint = fingerprintOf({ source: entry.source, route, message })

    const last = state.lastSent.get(fingerprint) ?? 0
    if (now - last < THROTTLE_MS) {
      state.pending.set(fingerprint, (state.pending.get(fingerprint) ?? 0) + 1)
      return
    }
    state.lastSent.set(fingerprint, now)
    if (state.lastSent.size > 2000) state.lastSent.clear() // bounded memory
    const count = 1 + (state.pending.get(fingerprint) ?? 0)
    state.pending.delete(fingerprint)

    const rpc = await getRpc()
    const { error } = await rpc('log_error', {
      p_fingerprint: fingerprint,
      p_source: entry.source,
      p_route: route,
      p_method: truncate(entry.method ?? null, 10),
      p_message: message,
      p_detail: truncate(entry.detail ? scrub(entry.detail) : null, 4096),
      p_count: count,
    })
    // Migration 0096 not applied yet (function/table missing): stay quiet and
    // stop trying for a while instead of failing on every error.
    if (error) state.disabledUntil = now + MISSING_TABLE_BACKOFF_MS
  } catch {
    state.disabledUntil = now + MISSING_TABLE_BACKOFF_MS
  }
}

/** Next.js control-flow "errors" that aren't failures (redirect, notFound, …). */
export function isNoise(err: unknown): boolean {
  const digest = typeof err === 'object' && err !== null && 'digest' in err ? String((err as { digest: unknown }).digest) : ''
  const message = err instanceof Error ? err.message : String(err ?? '')
  return (
    /^(NEXT_REDIRECT|NEXT_NOT_FOUND|NEXT_HTTP_ERROR_FALLBACK|DYNAMIC_SERVER_USAGE|BAILOUT_TO_CLIENT_SIDE_RENDERING)/.test(digest) ||
    /^(NEXT_REDIRECT|NEXT_NOT_FOUND)$/.test(message) ||
    (err instanceof Error && err.name === 'AbortError')
  )
}

function describe(err: unknown): { message: string; detail: string | null } {
  if (err instanceof Error) {
    const digest = 'digest' in err ? `digest: ${String((err as { digest: unknown }).digest)}\n` : ''
    return { message: `${err.name}: ${err.message}`, detail: `${digest}${err.stack ?? ''}` || null }
  }
  return { message: typeof err === 'string' ? err : format('%o', err), detail: null }
}

/** For instrumentation.ts onRequestError. */
export async function captureRequestError(
  err: unknown,
  request: { path: string; method: string },
  context: { routePath?: string; routeType?: string; renderSource?: string },
): Promise<void> {
  if (isNoise(err)) return
  const { message, detail } = describe(err)
  const where = [context.routeType, context.renderSource, context.routePath].filter(Boolean).join(' · ')
  await recordError({ source: 'request', route: request.path, method: request.method, message, detail: `${where}\n${detail ?? ''}`.trim() })
}

/** Explicit entry for cron / sync jobs that catch and carry on. */
export async function logServerError(context: string, err: unknown): Promise<void> {
  const { message, detail } = describe(err)
  await recordError({ source: 'job', route: context, message, detail })
}

let installed = false
let capturing = false

/**
 * Tees console.error into the log (Node runtime only, from instrumentation
 * register()). The original console.error always runs first and unchanged.
 * A leading "[tag]" (the codebase's convention, e.g. "[orders] ...") becomes
 * the route column.
 */
export function installConsoleCapture(): void {
  if (installed || !errorLogEnabled()) return
  installed = true
  const original = console.error.bind(console)
  console.error = (...args: unknown[]) => {
    original(...args)
    if (capturing) return // never recurse
    try {
      capturing = true
      const err = args.find((a) => a instanceof Error) as Error | undefined
      if (err && isNoise(err)) return
      const text = format(...args)
      const tag = text.match(/^\[([^\]]{1,80})\]/)?.[1] ?? null
      void recordError({ source: 'console', route: tag, message: text.split('\n')[0], detail: err?.stack ?? (text.includes('\n') ? text : null) })
    } catch {
      // logging must never break the caller
    } finally {
      capturing = false
    }
  }
}
