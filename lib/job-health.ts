import type { getAdminClient } from '@/lib/supabase'
import { syncHealth, type SyncRunRow } from '@/lib/sync-runs'
import { BACKUP_TABLES } from '@/lib/backup'
import { DATA_RETENTION_ACTION } from '@/lib/data-retention'
import { BARCODE_AUTOFILL_ACTION } from '@/lib/barcode-autofill'
import { INVOICE_PULL_EVERY_HOURS } from '@/lib/qb-invoice-pull'
import { OPEN_INVOICE_PULL_EVERY_HOURS } from '@/lib/qb-open-invoice-pull'
import { SALES_REP_PULL_EVERY_HOURS } from '@/lib/qb-sales-reps'

// Job health panel on /admin: for each background job, when it last ran and
// whether that worked. Written 2026-12-03 after three jobs had been quietly
// broken for days: GitHub's hourly show/hide schedule fired 1 time in ~43h,
// order emails were refused by the mail server since at least 11-30, and the
// customer sync had been off since August with nothing saying so.
//
// jobHealth is pure (tests/job-health.test.ts); loadJobHealthInputs reads the
// tables. Each job's own page has the detail.

export type HealthLevel = 'ok' | 'warning' | 'off' | 'unknown'

export interface JobHealth {
  key: string
  label: string
  href: string
  level: HealthLevel
  message: string
  /** When it last ran (ISO), if known. */
  lastRun: string | null
}

export interface JobHealthInputs {
  syncRuns: Pick<SyncRunRow, 'source' | 'status' | 'started_at'>[]
  wooRun: { started_at: string; mode: string; status: string; message: string | null } | null
  customerRun: { started_at: string; status: string; message: string | null } | null
  readinessRun: { started_at: string; status: string; message: string | null } | null
  /** Weekly register-sales watch (job_runs 'register_sales'); undefined = not checked. */
  registerRun?: { started_at: string; status: string; message: string | null; details?: { documents?: number } | null } | null
  /** Nightly backup (job_runs 'backup', lib/backup-run.ts). Optional: older callers/tests omit it. */
  backupRun?: { started_at: string; status: string; message: string | null; details?: { tables?: number; skipped?: string[] } | null } | null
  /** How many tables the backup should hold (lib/backup.ts BACKUP_TABLES). */
  backupExpected?: number
  /** Latest nightly clean-up (audit_log, lib/data-retention.ts); undefined = not checked. */
  cleanup?: { at: string; summary: string | null } | null
  /** DATA_RETENTION=off. */
  cleanupOff?: boolean
  /** Latest nightly barcode fill (audit_log, lib/barcode-autofill.ts); undefined = not checked. */
  barcodeFill?: { at: string; summary: string | null } | null
  /** BARCODE_AUTOFILL=off. */
  barcodeFillOff?: boolean
  /** QuickBooks pulls other than items (each a *_pull_state row); undefined = not checked. */
  qbPulls?: { invoices: PullState | null; repNames: PullState | null; customers: PullState | null; openInvoices?: PullState | null }
  qbSessionAt: string | null
  itemPull: { status: string | null; completed_at: string | null; requested_at: string | null; error_message: string | null } | null
  emails: { failed: number; fallback: number; sent: number; lastAt: string | null }
}

export interface PullState { status: string | null; completed_at: string | null; requested_at: string | null; error_message: string | null }

const HOUR = 3_600_000
const ago = (iso: string, now: number) => {
  const h = (now - Date.parse(iso)) / HOUR
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min ago`
  if (h < 48) return `${Math.round(h)} h ago`
  return `${Math.round(h / 24)} days ago`
}

export function jobHealth(i: JobHealthInputs, now: number = Date.now()): JobHealth[] {
  const out: JobHealth[] = []

  // Nightly Erply -> catalog sync (08:00 UTC, sync_runs).
  {
    const h = syncHealth(i.syncRuns, now)
    const last = [...i.syncRuns].filter((r) => r.source === 'cron').sort((a, b) => b.started_at.localeCompare(a.started_at))[0]
    out.push({ key: 'erply_sync', label: 'Nightly Erply sync', href: '/admin/sync', level: h.level, message: h.message, lastRun: last?.started_at ?? null })
  }

  // WordPress show/hide: hourly via the Web Connector, daily Vercel cron as backup.
  {
    const r = i.wooRun
    let level: HealthLevel, message: string
    if (!r) { level = 'unknown'; message = 'No runs recorded yet.' }
    else if ((now - Date.parse(r.started_at)) / HOUR > 3) { level = 'warning'; message = `No run for ${ago(r.started_at, now).replace(' ago', '')}; it should run hourly.` }
    else if (r.status === 'refused') { level = 'warning'; message = 'Refused: over its limit. Apply anyway on Erply sync if the numbers are expected.' }
    else if (r.status !== 'ok') { level = 'warning'; message = r.message ?? `Latest run: ${r.status}.` }
    else if (r.mode === 'dry') { level = 'off'; message = 'Dry runs only (WOO_VISIBILITY_MODE is not apply).' }
    else { level = 'ok'; message = r.message ?? 'Running hourly.' }
    out.push({ key: 'woo_visibility', label: 'ly-usa.com show/hide', href: '/admin/sync', level, message, lastRun: r?.started_at ?? null })
  }

  // Customer sync, daily 09:00 UTC (job_runs).
  {
    const r = i.customerRun
    let level: HealthLevel, message: string
    if (!r) { level = 'unknown'; message = 'No runs recorded yet (first at 09:00 UTC).' }
    else if ((now - Date.parse(r.started_at)) / HOUR > 26) { level = 'warning'; message = `No run for ${ago(r.started_at, now).replace(' ago', '')}; it should run daily.` }
    else if (r.status === 'off') { level = 'off'; message = r.message ?? 'Turned off.' }
    else if (r.status !== 'ok') { level = 'warning'; message = r.message ?? `Latest run: ${r.status}.` }
    else { level = 'ok'; message = r.message ?? 'Ran in the last day.' }
    out.push({ key: 'customer_sync', label: 'Customer sync (Erply ↔ ly-usa.com)', href: '/admin/customer-tiers', level, message, lastRun: r?.started_at ?? null })
  }

  // Erply readiness check, weekly on Mondays (job_runs, lib/erply-readiness-run.ts).
  {
    const r = i.readinessRun
    let level: HealthLevel, message: string
    if (!r) { level = 'unknown'; message = 'No check yet (Mondays, or Run now).' }
    else if ((now - Date.parse(r.started_at)) / HOUR > 8 * 24) { level = 'warning'; message = `No check for ${ago(r.started_at, now).replace(' ago', '')}; it should run weekly.` }
    else if (r.status !== 'ok') { level = 'warning'; message = r.message ?? 'The latest check found a problem.' }
    else { level = 'ok'; message = r.message ?? 'Checked this week.' }
    out.push({ key: 'erply_readiness', label: 'Erply readiness', href: '/admin/erply-readiness', level, message, lastRun: r?.started_at ?? null })
  }

  // Register sales watch, weekly with the readiness check (lib/register-sales-run.ts).
  // A warning once the register sells: the reorder rate counts QuickBooks only.
  if (i.registerRun !== undefined) {
    const r = i.registerRun
    let level: HealthLevel, message: string
    if (!r) { level = 'unknown'; message = 'No check yet (Mondays, with the Erply readiness check).' }
    else if (r.status === 'off') { level = 'off'; message = r.message ?? 'Erply is not configured.' }
    else if ((now - Date.parse(r.started_at)) / HOUR > 8 * 24) { level = 'warning'; message = `No check for ${ago(r.started_at, now).replace(' ago', '')}; it should run weekly.` }
    else if (r.status !== 'ok') { level = 'warning'; message = r.message ?? 'The latest check failed.' }
    else if ((r.details?.documents ?? 0) > 0) { level = 'warning'; message = `${r.message ?? 'The register is selling.'} The reorder report doesn't count these yet: time to add in-store sales (reorder plan, phase 3).` }
    else { level = 'ok'; message = r.message ?? 'No register sales.' }
    out.push({ key: 'register_sales', label: 'Register sales (Erply)', href: '/admin/reorder', level, message, lastRun: r?.started_at ?? null })
  }

  // Nightly backup, daily 11:00 UTC (job_runs 'backup', lib/backup-run.ts).
  if (i.backupRun !== undefined) {
    const r = i.backupRun
    let level: HealthLevel, message: string
    if (!r) { level = 'unknown'; message = 'No backup yet (nightly at 11:00 UTC, or Run backup now).' }
    else if ((now - Date.parse(r.started_at)) / HOUR > 26) { level = 'warning'; message = `No backup for ${ago(r.started_at, now).replace(' ago', '')}; it should run nightly.` }
    else if (r.status !== 'ok') { level = 'warning'; message = r.message ?? `Latest backup: ${r.status}.` }
    else {
      // Every table on the list saved? A table the database doesn't have yet
      // (a migration not run) is skipped by the backup, not an error.
      const saved = r.details?.tables ?? (Number(r.message?.match(/^(\d+) tables/)?.[1]) || null)
      const skipped = r.details?.skipped ?? []
      const expected = i.backupExpected
      if (expected && saved !== null && saved < expected) {
        level = 'warning'
        message = `Saved ${saved} of ${expected} tables${skipped.length ? `; not in the database: ${skipped.join(', ')} (a migration not run?)` : ''}.`
      } else { level = 'ok'; message = r.message ?? 'Backed up in the last day.' }
    }
    out.push({ key: 'backup', label: 'Nightly backup', href: '/admin/backups', level, message, lastRun: r?.started_at ?? null })
  }

  // Nightly clean-up, right after a good backup (lib/data-retention.ts).
  if (i.cleanup !== undefined) {
    const c = i.cleanup
    let level: HealthLevel, message: string
    if (i.cleanupOff) { level = 'off'; message = 'Turned off (DATA_RETENTION=off).' }
    else if (!c) { level = 'unknown'; message = 'No clean-up yet: it runs after the nightly backup.' }
    else if ((now - Date.parse(c.at)) / HOUR > 26) { level = 'warning'; message = `No clean-up for ${ago(c.at, now).replace(' ago', '')}; it runs after each good backup.` }
    else if (/failed/.test(c.summary ?? '')) { level = 'warning'; message = `Partly failed: ${c.summary}.` }
    else { level = 'ok'; message = `Removed old rows: ${c.summary ?? 'nothing'}.` }
    out.push({ key: 'cleanup', label: 'Nightly clean-up', href: '/admin/database', level, message, lastRun: c?.at ?? null })
  }

  // Nightly barcode fill from QuickBooks, 10:30 UTC (lib/barcode-autofill.ts).
  if (i.barcodeFill !== undefined) {
    const b = i.barcodeFill
    let level: HealthLevel, message: string
    if (i.barcodeFillOff) { level = 'off'; message = 'Turned off (BARCODE_AUTOFILL=off).' }
    else if (!b) { level = 'unknown'; message = 'No run yet (nightly at 10:30 UTC).' }
    else if ((now - Date.parse(b.at)) / HOUR > 26) { level = 'warning'; message = `No run for ${ago(b.at, now).replace(' ago', '')}; it should run nightly.` }
    else { level = 'ok'; message = (b.summary ?? 'Ran.').replace(/ Set: .*$/, '') }
    out.push({ key: 'barcode_fill', label: 'Barcode fill from QuickBooks', href: '/admin/audit-log', level, message, lastRun: b?.at ?? null })
  }

  // QuickBooks Web Connector: calls in every 15 minutes. One missed call (a
  // 30-minute gap) happens; two in a row means it is stuck or off. The old
  // 1-hour limit missed the 2026-12-29 stall: a session hung at 20:28 UTC,
  // the Web Connector said "another update in progress" and nothing
  // connected for 45 minutes until it was restarted.
  {
    const at = i.qbSessionAt
    let level: HealthLevel, message: string
    if (!at) { level = 'unknown'; message = 'Has never connected.' }
    else if ((now - Date.parse(at)) / HOUR > QBWC_STALL_MINUTES / 60) {
      level = 'warning'
      message = `Last connected ${ago(at, now)}; it should every 15 minutes. Is the QuickBooks PC on? If the Web Connector says "another update in progress", exit it fully and reopen it.`
    }
    else { level = 'ok'; message = `Connected ${ago(at, now)}.` }
    out.push({ key: 'qbwc', label: 'QuickBooks Web Connector', href: '/admin/quickbooks', level, message, lastRun: at })
  }

  // QuickBooks item pull, daily through the Web Connector.
  {
    const p = i.itemPull
    let level: HealthLevel, message: string
    if (!p || !p.completed_at) { level = 'unknown'; message = 'No item pull has finished yet.' }
    else if (p.status === 'error') { level = 'warning'; message = `Last pull failed: ${p.error_message ?? 'unknown error'}.` }
    else if ((now - Date.parse(p.completed_at)) / HOUR > 26) { level = 'warning'; message = `Last finished ${ago(p.completed_at, now)}; it should run daily.` }
    else { level = 'ok'; message = `Finished ${ago(p.completed_at, now)}.` }
    out.push({ key: 'qb_item_pull', label: 'QuickBooks item pull', href: '/admin/quickbooks-changes', level, message, lastRun: p?.completed_at ?? null })
  }

  // QuickBooks invoice history and rep names (weekly), and the customer list (on request).
  if (i.qbPulls) {
    const p = i.qbPulls
    out.push({ key: 'qb_invoice_pull', label: 'QuickBooks invoice pull', href: '/admin/quickbooks/customers', ...pullHealth(p.invoices, INVOICE_PULL_EVERY_HOURS, 'weekly', now), lastRun: p.invoices?.completed_at ?? null })
    // Unpaid invoices, daily (lib/qb-open-invoice-pull.ts, 0123). Absent before 0123.
    if (p.openInvoices !== undefined) out.push({ key: 'qb_open_invoice_pull', label: 'QuickBooks unpaid invoices', href: '/admin/quickbooks/customers', ...pullHealth(p.openInvoices, OPEN_INVOICE_PULL_EVERY_HOURS + 6, 'daily', now), lastRun: p.openInvoices?.completed_at ?? null })
    out.push({ key: 'qb_rep_names', label: 'QuickBooks rep names', href: '/admin/customer-reps', ...pullHealth(p.repNames, SALES_REP_PULL_EVERY_HOURS, 'weekly', now), lastRun: p.repNames?.completed_at ?? null })
    out.push({ key: 'qb_customer_pull', label: 'QuickBooks customer pull', href: '/admin/quickbooks/customers', ...pullHealth(p.customers, CUSTOMER_PULL_STALE_HOURS, 'on request', now), lastRun: p.customers?.completed_at ?? null })
  }

  // Emails, last 7 days (email_log).
  {
    const e = i.emails
    let level: HealthLevel, message: string
    if (e.failed > 0) { level = 'warning'; message = `${e.failed} failed in the last 7 days.` }
    else if (e.fallback > 0) { level = 'warning'; message = `${e.fallback} sent from the mailbox because the sender was refused: fix SALES_ALERT_FROM.` }
    else if (e.sent > 0) { level = 'ok'; message = `${e.sent} sent in the last 7 days, none failed.` }
    else { level = 'unknown'; message = 'Nothing sent in the last 7 days. Send a test to check.' }
    out.push({ key: 'emails', label: 'Emails', href: '/admin/emails', level, message, lastRun: e.lastAt })
  }

  return out
}

/** No Web Connector call for this long = two missed 15-minute check-ins. */
export const QBWC_STALL_MINUTES = 35

/** The customer pull only runs on request; after a month, new customers and Rep changes are missing. */
export const CUSTOMER_PULL_STALE_HOURS = 30 * 24

/** One QuickBooks pull's state: running, failed, overdue (a day's grace past its schedule), or fine. */
export function pullHealth(p: PullState | null, everyHours: number, schedule: string, now: number = Date.now()): { level: HealthLevel; message: string } {
  if (!p) return { level: 'unknown', message: 'Not set up yet.' }
  if (p.status === 'requested' || p.status === 'in_progress') {
    if (p.requested_at && (now - Date.parse(p.requested_at)) / HOUR > 24) return { level: 'warning', message: `Requested ${ago(p.requested_at, now)} and not finished. Is Web Connector running?` }
    return { level: 'ok', message: p.status === 'in_progress' ? 'Running now.' : 'Waiting for the next Web Connector run.' }
  }
  if (p.status === 'error') return { level: 'warning', message: `Last pull failed: ${p.error_message ?? 'unknown error'}.` }
  if (!p.completed_at) return { level: 'unknown', message: 'No pull has finished yet.' }
  if ((now - Date.parse(p.completed_at)) / HOUR > everyHours + 24) {
    return { level: 'warning', message: `Last finished ${ago(p.completed_at, now)}; it runs ${schedule}${schedule === 'on request' ? ': pull again to bring in new customers and Rep changes' : ''}.` }
  }
  return { level: 'ok', message: `Finished ${ago(p.completed_at, now)}.` }
}

/** Reads each job's latest state. A table that can't be read counts as no data, not a crash. */
export async function loadJobHealthInputs(db: ReturnType<typeof getAdminClient>, now: number = Date.now()): Promise<JobHealthInputs> {
  const weekAgo = new Date(now - 7 * 24 * HOUR).toISOString()
  const pullSel = 'status, completed_at, requested_at, error_message'
  const [sync, woo, cust, ready, register, qb, pull, mail, backup, cleanup, invPull, repPull, custPull, barcodeFill, openPull] = await Promise.all([
    db.from('sync_runs').select('source, status, started_at').order('started_at', { ascending: false }).limit(10),
    db.from('woo_visibility_runs').select('started_at, mode, status, message').order('started_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('job_runs').select('started_at, status, message').eq('job', 'customer_sync').order('started_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('job_runs').select('started_at, status, message').eq('job', 'erply_readiness').order('started_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('job_runs').select('started_at, status, message, details').eq('job', 'register_sales').order('started_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('qb_sessions').select('opened_at').order('opened_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('qb_item_pull_state').select('status, completed_at, requested_at, error_message').eq('id', 1).maybeSingle(),
    db.from('email_log').select('status, sent_at').gte('sent_at', weekAgo).order('sent_at', { ascending: false }).limit(1000),
    db.from('job_runs').select('started_at, status, message, details').eq('job', 'backup').order('started_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('audit_log').select('created_at, new_value').eq('action', DATA_RETENTION_ACTION).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('qb_invoice_pull_state').select(pullSel).eq('id', 1).maybeSingle(),
    db.from('qb_sales_rep_pull_state').select(pullSel).eq('id', 1).maybeSingle(),
    db.from('qb_customer_pull_state').select(pullSel).eq('id', 1).maybeSingle(),
    db.from('audit_log').select('created_at, new_value').eq('action', BARCODE_AUTOFILL_ACTION).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('qb_open_invoice_pull_state').select(pullSel).eq('id', 1).maybeSingle(),
  ])
  const cleanupRow = cleanup.data as { created_at: string; new_value: string | null } | null
  const mails = (mail.data ?? []) as { status: string; sent_at: string }[]
  return {
    syncRuns: (sync.data ?? []) as JobHealthInputs['syncRuns'],
    wooRun: (woo.data as JobHealthInputs['wooRun']) ?? null,
    customerRun: (cust.data as JobHealthInputs['customerRun']) ?? null,
    readinessRun: (ready.data as JobHealthInputs['readinessRun']) ?? null,
    registerRun: (register.data as JobHealthInputs['registerRun']) ?? null,
    backupRun: (backup.data as JobHealthInputs['backupRun']) ?? null,
    backupExpected: BACKUP_TABLES.length,
    cleanup: cleanupRow ? { at: cleanupRow.created_at, summary: cleanupRow.new_value } : null,
    cleanupOff: process.env.DATA_RETENTION === 'off',
    barcodeFill: barcodeFill.data ? { at: (barcodeFill.data as { created_at: string }).created_at, summary: (barcodeFill.data as { new_value: string | null }).new_value } : null,
    barcodeFillOff: process.env.BARCODE_AUTOFILL === 'off',
    qbPulls: {
      invoices: (invPull.data as PullState | null) ?? null,
      // undefined before migration 0123 (table missing): no line on the panel.
      ...(openPull.error ? {} : { openInvoices: (openPull.data as PullState | null) ?? null }),
      repNames: (repPull.data as PullState | null) ?? null,
      customers: (custPull.data as PullState | null) ?? null,
    },
    qbSessionAt: (qb.data as { opened_at: string } | null)?.opened_at ?? null,
    itemPull: (pull.data as JobHealthInputs['itemPull']) ?? null,
    emails: {
      failed: mails.filter((m) => m.status === 'failed').length,
      fallback: mails.filter((m) => m.status === 'sent_fallback').length,
      sent: mails.filter((m) => m.status === 'sent').length,
      lastAt: mails[0]?.sent_at ?? null,
    },
  }
}
