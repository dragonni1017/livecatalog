// Missing customer info suggested by reps (migration 0103). A rep fills in a
// QuickBooks customer's missing email, phone or company, or leaves a note; the
// office keys it into QuickBooks and marks it done (/admin/customer-info).
// QuickBooks stays the master: nothing here changes qb_customer_directory.
// Pure rules shared by the rep route, the admin route and the pages.
import { emailsOf } from '@/lib/customer-reps'

export const SUGGEST_FIELDS = ['email', 'phone', 'company', 'note'] as const
export type SuggestField = (typeof SUGGEST_FIELDS)[number]
export type SuggestStatus = 'open' | 'done' | 'dismissed'

export const FIELD_LABEL: Record<SuggestField, string> = { email: 'Email', phone: 'Phone', company: 'Company', note: 'Note' }
export const STATUS_LABEL: Record<SuggestStatus, string> = { open: 'Waiting for the office', done: 'Added to QuickBooks', dismissed: 'Dismissed' }

export interface SuggestionRow {
  id: string
  qb_customer_list_id: string
  customer_name: string
  field: SuggestField
  value: string
  qb_value: string | null
  suggested_by: string
  suggested_at: string
  status: SuggestStatus
  resolved_by: string | null
  resolved_at: string | null
}

/** The QuickBooks customer a suggestion is about, as currently pulled. */
export interface DirValues {
  email: string | null
  phone: string | null
  company_name: string | null
}

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/i
const PHONE_CHARS = /^[0-9+().\-\s/xext#]+$/i
const digits = (s: string | null | undefined) => String(s ?? '').replace(/\D/g, '')
const normCompany = (s: string | null | undefined) =>
  String(s ?? '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '')
const clean = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '')

/**
 * The rep's form ({ email?, phone?, company?, note? }) as rows to store, one
 * per filled field. Blank fields are skipped; at least one must be filled.
 */
export function validateSuggestion(input: unknown): { ok: true; rows: { field: SuggestField; value: string }[] } | { ok: false; error: string } {
  const b = (input ?? {}) as Record<string, unknown>
  const rows: { field: SuggestField; value: string }[] = []
  const email = clean(b.email).toLowerCase()
  if (email) {
    if (email.length > 200 || !EMAIL.test(email)) return { ok: false, error: 'Enter a valid email address.' }
    rows.push({ field: 'email', value: email })
  }
  const phone = clean(b.phone)
  if (phone) {
    const d = digits(phone)
    if (phone.length > 40 || !PHONE_CHARS.test(phone) || d.length < 10 || d.length > 15) return { ok: false, error: 'Enter a phone number with area code.' }
    rows.push({ field: 'phone', value: phone })
  }
  const company = clean(b.company)
  if (company) {
    if (company.length < 2 || company.length > 100) return { ok: false, error: 'Company name should be 2 to 100 characters.' }
    rows.push({ field: 'company', value: company })
  }
  const note = typeof b.note === 'string' ? b.note.trim() : ''
  if (note) {
    if (note.length > 500) return { ok: false, error: 'Keep the note under 500 characters.' }
    rows.push({ field: 'note', value: note })
  }
  if (rows.length === 0) return { ok: false, error: 'Fill in at least one field.' }
  return { ok: true, rows }
}

/** What QuickBooks has for that field right now (null for a note). */
export function qbValueOf(field: SuggestField, dir: DirValues | null | undefined): string | null {
  if (!dir) return null
  if (field === 'email') return dir.email?.trim() || null
  if (field === 'phone') return dir.phone?.trim() || null
  if (field === 'company') return dir.company_name?.trim() || null
  return null
}

/** True once QuickBooks (as last pulled) holds the suggested value. Notes never are. */
export function isInQuickBooks(field: SuggestField, value: string, dir: DirValues | null | undefined): boolean {
  if (!dir) return false
  if (field === 'email') return emailsOf(dir.email).includes(value.trim().toLowerCase())
  if (field === 'phone') {
    const want = digits(value).slice(-10)
    return want.length === 10 && digits(dir.phone).slice(-10) === want
  }
  if (field === 'company') return normCompany(value).length > 0 && normCompany(dir.company_name) === normCompany(value)
  return false
}

/** Same customer, field and value as an open suggestion = a repeat (not stored twice). */
export function sameSuggestion(a: { field: string; value: string }, b: { field: string; value: string }): boolean {
  if (a.field !== b.field) return false
  if (a.field === 'phone') return digits(a.value) === digits(b.value)
  if (a.field === 'company') return normCompany(a.value) === normCompany(b.value)
  return a.value.trim().toLowerCase() === b.value.trim().toLowerCase()
}

/** CSV for keying into QuickBooks (Excel opens it). */
export function suggestionsCsv(rows: (SuggestionRow & { qbNow: string | null; inQuickBooks: boolean })[]): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '')
    // A leading = + - @ would run as a formula in Excel.
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
  }
  const head = ['QuickBooks customer', 'Field', 'Suggested value', 'QuickBooks has now', 'Already in QuickBooks', 'Suggested by', 'Suggested on', 'Status', 'QuickBooks ListID']
  const lines = rows.map((r) => [
    r.customer_name, FIELD_LABEL[r.field], r.value, r.qbNow ?? '', r.inQuickBooks ? 'Yes' : '', r.suggested_by,
    r.suggested_at.slice(0, 10), STATUS_LABEL[r.status], r.qb_customer_list_id,
  ].map(esc).join(','))
  return [head.join(','), ...lines].join('\r\n') + '\r\n'
}
