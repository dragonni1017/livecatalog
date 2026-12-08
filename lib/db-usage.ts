// How full the database is, against the Supabase plan's limit (migration 0106,
// db_usage()). Shown on /admin/database, and as a dashboard warning from 80%.
// DB_SIZE_LIMIT_MB overrides the 500 MB free-plan limit if the plan changes.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { rpc: (fn: string, args?: Record<string, unknown>) => any }

export const FREE_PLAN_LIMIT_MB = 500
export const limitBytes = (env: Record<string, string | undefined> = process.env) => {
  const mb = Number(env.DB_SIZE_LIMIT_MB)
  return (Number.isFinite(mb) && mb > 0 ? mb : FREE_PLAN_LIMIT_MB) * 1_000_000
}

export interface DbUsage {
  databaseBytes: number
  tables: { name: string; bytes: number }[]
  limitBytes: number
  percent: number
  level: 'ok' | 'warn' | 'full'
}

/** ok under 80%, warn from 80%, full from 95%. */
export function usageLevel(percent: number): DbUsage['level'] {
  return percent >= 95 ? 'full' : percent >= 80 ? 'warn' : 'ok'
}

/** null before migration 0106, or if the size can't be read. Never throws. */
export async function loadDbUsage(db: Db, env: Record<string, string | undefined> = process.env): Promise<DbUsage | null> {
  try {
    const { data, error } = await db.rpc('db_usage')
    if (error || !data || typeof data.database_bytes !== 'number') return null
    const limit = limitBytes(env)
    const percent = Math.round((data.database_bytes / limit) * 1000) / 10
    const tables = Array.isArray(data.tables)
      ? (data.tables as { name: unknown; bytes: unknown }[]).filter((t) => typeof t.name === 'string' && typeof t.bytes === 'number').map((t) => ({ name: t.name as string, bytes: t.bytes as number }))
      : []
    return { databaseBytes: data.database_bytes, tables, limitBytes: limit, percent, level: usageLevel(percent) }
  } catch {
    return null
  }
}

export const mb = (bytes: number) => `${(bytes / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: bytes < 10_000_000 ? 1 : 0 })} MB`
