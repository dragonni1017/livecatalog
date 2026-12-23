/**
 * Minimal SMTP email wrapper (Titan Mail).
 *
 * Generic on purpose — no feature-specific content lives here. Sending is a
 * no-op-by-guard: callers should check isEmailConfigured() first; if the
 * TITAN_SMTP_* / REORDER_ALERT_* env vars aren't set, the feature stays dormant
 * instead of throwing.
 */
import nodemailer from 'nodemailer'

// True when the SMTP transport itself is configured, independent of any one
// feature's recipient var. Feature-specific guards (isEmailConfigured below,
// or the sales-alert check in /api/orders) build on top of this.
export function isSmtpConfigured(): boolean {
  return Boolean(
    process.env.TITAN_SMTP_HOST &&
    process.env.TITAN_SMTP_PORT &&
    process.env.TITAN_SMTP_USER &&
    process.env.TITAN_SMTP_PASS
  )
}

export function isEmailConfigured(): boolean {
  // REORDER_ALERT_FROM is optional — defaults to the authenticated mailbox.
  return isSmtpConfigured() && Boolean(process.env.REORDER_ALERT_TO)
}

interface MailArgs {
  to: string
  subject: string
  text: string
  // Optional Reply-To — e.g. the order's customer, so a rep hitting "Reply"
  // lands in a message to the customer rather than back to the system mailbox.
  replyTo?: string
  // Optional "from" override; defaults to REORDER_ALERT_FROM or the mailbox.
  from?: string
  // Optional CC recipient(s) — e.g. the sales rep on an order notification.
  cc?: string
  // What this email is, for email_log (/admin/emails), e.g. 'order_customer'.
  kind?: string
}

/**
 * An address that can never receive mail: the reserved test domains
 * (example.com / .net / .org, RFC 2606) and test TLDs (.test, .example,
 * .invalid, .localhost). The e2e tests type e2etest-…@example.com into the
 * cart, and the nightly abandoned-cart email bounced off each one (2026-12).
 */
export function isUndeliverableEmail(email: string | null | undefined): boolean {
  const domain = String(email ?? '').trim().toLowerCase().split('@')[1] ?? ''
  if (!domain) return true
  return /(^|\.)example\.(com|net|org)$/.test(domain) || /\.(test|example|invalid|localhost)$/.test(domain) || domain === 'localhost'
}

/** The mail server refused the From address (Titan: "553 ... Sender address rejected: not owned by user"). */
export function isSenderRejected(err: unknown): boolean {
  const e = err as { responseCode?: number; response?: string; message?: string } | null
  const text = `${e?.response ?? ''} ${e?.message ?? ''}`
  return /sender address rejected|not owned by user/i.test(text) || (e?.responseCode === 553 && /sender|from/i.test(text))
}

/**
 * The receiving server said this address can't take mail at all (it doesn't
 * exist, or the provider remembers it bouncing): retrying won't help. Not the
 * From being refused (isSenderRejected), not a full mailbox or a timeout.
 * Titan, 2026-12-23: "550 5.4.6 ... 'Mailbox does not exist' within the last
 * 30 days".
 */
const PERMANENT_BOUNCE = /all recipients were rejected|mailbox (does not exist|unavailable|not found)|user unknown|no such user|recipient address rejected|\b5\.1\.1\b|\b5\.4\.6\b/i
/** A temporary refusal (4xx, e.g. greylisting "450 4.2.0"): try again later, never a bounce. */
const TEMPORARY = /\b4\d\d[ -]|\b4\.\d{1,3}\.\d{1,3}\b/
export function isRecipientRejected(err: unknown): boolean {
  if (isSenderRejected(err)) return false
  const e = err as { responseCode?: number; response?: string; message?: string } | string | null
  if (typeof e === 'object' && e?.responseCode != null && e.responseCode < 500) return false
  const text = typeof e === 'string' ? e : `${e?.response ?? ''} ${e?.message ?? ''}`
  return PERMANENT_BOUNCE.test(text) && !TEMPORARY.test(text)
}

/** Days a permanent bounce keeps an address off automatic emails. */
export const BOUNCE_DAYS = 180

/**
 * Of these addresses, the ones that bounced permanently in the last
 * BOUNCE_DAYS (failed email_log rows, migration 0087), lower-cased. Only
 * automatic nudges (abandoned cart, back in stock) skip them; an email a
 * person asked for still goes out. Empty when the log can't be read (sending
 * is then as before).
 */
export async function bouncedRecipients(db: { from: (t: string) => unknown }, emails: string[], now: Date = new Date()): Promise<Set<string>> {
  const wanted = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))]
  const out = new Set<string>()
  if (!wanted.length) return out
  const since = new Date(now.getTime() - BOUNCE_DAYS * 864e5).toISOString()
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q = (db as any).from('email_log').select('recipient, error').eq('status', 'failed').gte('sent_at', since).not('error', 'is', null).order('sent_at', { ascending: false }).limit(1000)
    const { data, error } = await q
    if (error) { console.error('[email] bounce check failed:', error.message); return out }
    for (const r of (data ?? []) as { recipient: string; error: string }[]) {
      const k = String(r.recipient).trim().toLowerCase()
      if (wanted.includes(k) && isRecipientRejected(r.error)) out.add(k)
    }
  } catch (err) {
    console.error('[email] bounce check failed:', err)
  }
  return out
}

// One email_log row per send (migration 0087). Never throws: a logging problem
// must not turn a sent email into a reported failure.
async function logSend(row: { kind?: string; recipient: string; subject: string; from_address: string | undefined; status: 'sent' | 'sent_fallback' | 'failed'; error?: string }) {
  try {
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return
    const { getAdminClient } = await import('@/lib/supabase')
    const { error } = await getAdminClient().from('email_log').insert({
      kind: row.kind ?? null,
      recipient: row.recipient,
      subject: row.subject.slice(0, 300),
      from_address: row.from_address ?? null,
      status: row.status,
      error: row.error ? row.error.slice(0, 500) : null,
    })
    if (error) console.error('[email] could not log the send:', error.message)
  } catch (err) {
    console.error('[email] could not log the send:', err)
  }
}

/**
 * Sends one email and logs it to email_log. When the server refuses the
 * requested From (an address the SMTP mailbox doesn't own), it retries once
 * from the mailbox itself, keeping replies pointed at the requested address,
 * and logs that as sent_fallback so the setting gets fixed. Still throws when
 * nothing was sent, as before.
 */
export async function sendMail({ to, subject, text, replyTo, from, cc, kind }: MailArgs): Promise<'sent' | 'sent_fallback'> {
  const port = parseInt(process.env.TITAN_SMTP_PORT ?? '465', 10)

  // Create the transporter per-call: serverless functions cold-start, so a
  // long-lived global pool buys nothing and can hold dead sockets.
  const transporter = nodemailer.createTransport({
    host: process.env.TITAN_SMTP_HOST,
    port,
    secure: port === 465, // SSL on 465, STARTTLS otherwise
    auth: {
      user: process.env.TITAN_SMTP_USER,
      pass: process.env.TITAN_SMTP_PASS,
    },
    // Don't let a bad mailbox / blocked port hang a sync indefinitely.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  })

  // Default the "from" to the authenticated mailbox if not explicitly set.
  const mailbox = process.env.TITAN_SMTP_USER
  const sender = from || process.env.REORDER_ALERT_FROM || mailbox
  const send = (f: string | undefined, r: string | undefined) =>
    transporter.sendMail({ from: f, to, subject, text, ...(r ? { replyTo: r } : {}), ...(cc ? { cc } : {}) })

  try {
    await send(sender, replyTo)
    await logSend({ kind, recipient: to, subject, from_address: sender, status: 'sent' })
    return 'sent'
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (isSenderRejected(err) && mailbox && sender && sender.toLowerCase() !== mailbox.toLowerCase()) {
      try {
        await send(mailbox, replyTo || sender)
        await logSend({ kind, recipient: to, subject, from_address: mailbox, status: 'sent_fallback', error: `From ${sender} refused: ${message}` })
        return 'sent_fallback'
      } catch (retryErr) {
        const retryMessage = retryErr instanceof Error ? retryErr.message : String(retryErr)
        await logSend({ kind, recipient: to, subject, from_address: mailbox, status: 'failed', error: `From ${sender} refused, then from the mailbox: ${retryMessage}` })
        throw retryErr
      }
    }
    await logSend({ kind, recipient: to, subject, from_address: sender, status: 'failed', error: message })
    throw err
  }
}
