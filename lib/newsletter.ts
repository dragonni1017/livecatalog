// Newsletter / new-arrivals signups (migration 0110). Shared by the public
// /api/newsletter route, the footer form and /admin/newsletter.
//
// Collected only: nothing emails these addresses yet. Sending anything is a
// separate decision (the owner declined email nudges before), so the form
// promises no schedule.

export const NEWSLETTER_TABLE = 'newsletter_signups'
export const MAX_EMAIL = 254
// Hidden field a person never fills in; bots that fill every input do.
export const HONEYPOT_FIELD = 'website'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export type SignupParse = { email: string } | { spam: true } | { error: string }

/** Validates a signup body. A filled honeypot is `spam` (answered like a success, never stored). */
export function parseSignup(body: unknown): SignupParse {
  if (!body || typeof body !== 'object') return { error: 'Invalid request.' }
  const b = body as Record<string, unknown>
  const trap = b[HONEYPOT_FIELD]
  if (typeof trap === 'string' && trap.trim() !== '') return { spam: true }
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : ''
  if (!email || email.length > MAX_EMAIL || !EMAIL_RE.test(email)) return { error: 'Please enter a valid email address.' }
  return { email }
}

/** One CSV cell, quoted when it holds a comma, quote or newline. */
function csvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

export interface SignupRow {
  email: string
  source: string
  created_at: string
}

/** The admin export: email, signed up (UTC date), where. */
export function signupsCsv(rows: SignupRow[]): string {
  const lines = ['email,signed_up,source', ...rows.map((r) => [r.email, r.created_at.slice(0, 10), r.source].map(csvCell).join(','))]
  return lines.join('\r\n') + '\r\n'
}
