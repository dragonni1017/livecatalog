import type { getAdminClient } from '@/lib/supabase'
import { syncHealth, type SyncRunRow } from '@/lib/sync-runs'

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
  /** Nightly backup (job_runs 'backup', lib/backup-run.ts). Optional: older callers/tests omit it. */
  backupRun?: { started_at: string; status: string; message: string | null } | null
  qbSessionAt: string | null
  itemPull: { status: string | null; completed_at: string | null; requested_at: string | null; error_message: string | null } | null
  emails: { failed: number; fallback: number; sent: number; lastAt: string | null }
}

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

  // Nightly backup, daily 11:00 UTC (job_runs 'backup', lib/backup-run.ts).
  if (i.backupRun !== undefined) {
    const r = i.backupRun
    let level: HealthLevel, message: string
    if (!r) { level = 'unknown'; message = 'No backup yet (nightly at 11:00 UTC, or Run backup now).' }
    else if ((now - Date.parse(r.started_at)) / HOUR > 26) { level = 'warning'; message = `No backup for ${ago(r.started_at, now).replace(' ago', '')}; it should run nightly.` }
    else if (r.status !== 'ok') { level = 'warning'; message = r.message ?? `Latest backup: ${r.status}.` }
    else { level = 'ok'; message = r.message ?? 'Backed up in the last day.' }
    out.push({ key: 'backup', label: 'Nightly backup', href: '/admin/backups', level, message, lastRun: r?.started_at ?? null })
  }

  // QuickBooks Web Connector: calls in every 15 minutes.
  {
    const at = i.qbSessionAt
    let level: HealthLevel, message: string
    if (!at) { level = 'unknown'; message = 'Has never connected.' }
    else if ((now - Date.parse(at)) / HOUR > 1) { level = 'warning'; message = `Last connected ${ago(at, now)}; it should every 15 minutes. Is the QuickBooks PC on?` }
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

/** Reads each job's latest state. A table that can't be read counts as no data, not a crash. */
export async function loadJobHealthInputs(db: ReturnType<typeof getAdminClient>, now: number = Date.now()): Promise<JobHealthInputs> {
  const weekAgo = new Date(now - 7 * 24 * HOUR).toISOString()
  const [sync, woo, cust, ready, qb, pull, mail, backup] = await Promise.all([
    db.from('sync_runs').select('source, status, started_at').order('started_at', { ascending: false }).limit(10),
    db.from('woo_visibility_runs').select('started_at, mode, status, message').order('started_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('job_runs').select('started_at, status, message').eq('job', 'customer_sync').order('started_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('job_runs').select('started_at, status, message').eq('job', 'erply_readiness').order('started_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('qb_sessions').select('opened_at').order('opened_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('qb_item_pull_state').select('status, completed_at, requested_at, error_message').eq('id', 1).maybeSingle(),
    db.from('email_log').select('status, sent_at').gte('sent_at', weekAgo).order('sent_at', { ascending: false }).limit(1000),
    db.from('job_runs').select('started_at, status, message').eq('job', 'backup').order('started_at', { ascending: false }).limit(1).maybeSingle(),
  ])
  const mails = (mail.data ?? []) as { status: string; sent_at: string }[]
  return {
    syncRuns: (sync.data ?? []) as JobHealthInputs['syncRuns'],
    wooRun: (woo.data as JobHealthInputs['wooRun']) ?? null,
    customerRun: (cust.data as JobHealthInputs['customerRun']) ?? null,
    readinessRun: (ready.data as JobHealthInputs['readinessRun']) ?? null,
    backupRun: (backup.data as JobHealthInputs['backupRun']) ?? null,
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
