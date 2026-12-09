// Admin switches for the app's alert emails (alert_settings, migration 0077).
// A missing row or table (pre-migration) or a failed read means "on": the
// switch only ever turns an email off on purpose.
//
// Migration 0114 adds the low-stock default threshold and recipients, set on
// /admin/products. Empty (null) or before 0114 = the env var, as before:
// REORDER_THRESHOLD (else 5) and REORDER_ALERT_TO.
import type { SupabaseClient } from '@supabase/supabase-js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DB = SupabaseClient<any, 'public', any>

export const DEFAULT_THRESHOLD = 5
export const THRESHOLD_MAX = 100000
export const MAX_RECIPIENTS = 5
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/

export async function isLowStockEmailEnabled(db: DB): Promise<boolean> {
  const { data, error } = await db.from('alert_settings').select('low_stock_email_enabled').eq('id', 1).maybeSingle()
  if (error) console.error('[alert-settings] read failed, treating low-stock email as on:', error.message)
  return data?.low_stock_email_enabled !== false
}

export async function setLowStockEmailEnabled(db: DB, enabled: boolean): Promise<void> {
  const { error } = await db
    .from('alert_settings')
    .upsert({ id: 1, low_stock_email_enabled: enabled, updated_at: new Date().toISOString() })
  if (error) throw error
}

/** REORDER_THRESHOLD, else 5. */
export function envThreshold(): number {
  const n = parseInt(process.env.REORDER_THRESHOLD ?? '', 10)
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_THRESHOLD
}

/** Comma/semicolon/space separated addresses, lower-cased, de-duplicated. Pure. */
export function splitRecipients(raw: string | null | undefined): string[] {
  return [...new Set((raw ?? '').split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))]
}

/** Validates the recipients field: null = use the env var. */
export function parseRecipients(raw: unknown): { value: string | null } | { error: string } {
  if (raw === null || (typeof raw === 'string' && raw.trim() === '')) return { value: null }
  if (typeof raw !== 'string') return { error: 'Enter email addresses.' }
  const list = splitRecipients(raw)
  const bad = list.find((e) => !EMAIL_RE.test(e) || e.length > 254)
  if (bad) return { error: `"${bad}" isn't an email address.` }
  if (list.length > MAX_RECIPIENTS) return { error: `Up to ${MAX_RECIPIENTS} addresses.` }
  return { value: list.join(', ') }
}

/** Validates the default threshold: null = use the env var. */
export function parseThreshold(raw: unknown): { value: number | null } | { error: string } {
  if (raw === null || raw === '') return { value: null }
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN
  if (!Number.isInteger(n) || n < 0 || n > THRESHOLD_MAX) return { error: `The default threshold must be a whole number from 0 to ${THRESHOLD_MAX.toLocaleString('en-US')}.` }
  return { value: n }
}

export interface LowStockSettings {
  enabled: boolean
  /** What the alert uses: the admin value, else the env var, else 5. */
  threshold: number
  thresholdFromAdmin: boolean
  /** Who gets it: the admin list, else REORDER_ALERT_TO. Empty = nobody. */
  recipients: string[]
  recipientsFromAdmin: boolean
  /** Migration 0114 applied (the fields can be saved). */
  editable: boolean
}

/** Pure: the effective settings from the stored row and the env. */
export function effectiveSettings(row: { low_stock_email_enabled?: boolean | null; low_stock_threshold?: number | null; low_stock_recipients?: string | null } | null, editable: boolean): LowStockSettings {
  const adminThreshold = typeof row?.low_stock_threshold === 'number' ? row.low_stock_threshold : null
  const adminRecipients = splitRecipients(row?.low_stock_recipients)
  return {
    enabled: row?.low_stock_email_enabled !== false,
    threshold: adminThreshold ?? envThreshold(),
    thresholdFromAdmin: adminThreshold !== null,
    recipients: adminRecipients.length ? adminRecipients : splitRecipients(process.env.REORDER_ALERT_TO),
    recipientsFromAdmin: adminRecipients.length > 0,
    editable,
  }
}

/** Never throws: a failed read falls back to the env vars, email on. */
export async function getLowStockSettings(db: DB): Promise<LowStockSettings> {
  const full = await db.from('alert_settings').select('low_stock_email_enabled, low_stock_threshold, low_stock_recipients').eq('id', 1).maybeSingle()
  if (!full.error) return effectiveSettings(full.data, true)
  // Before migration 0114: only the on/off switch exists.
  return effectiveSettings({ low_stock_email_enabled: await isLowStockEmailEnabled(db) }, false)
}

/** Saves the default threshold and recipients (null = back to the env var). */
export async function setLowStockDefaults(db: DB, patch: { low_stock_threshold?: number | null; low_stock_recipients?: string | null }): Promise<void> {
  const { error } = await db.from('alert_settings').upsert({ id: 1, ...patch, updated_at: new Date().toISOString() })
  if (error) throw error
}
