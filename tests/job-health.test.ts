import { describe, expect, it } from 'vitest'
import { jobHealth, pullHealth, type JobHealthInputs, type PullState } from '@/lib/job-health'

const NOW = Date.parse('2026-12-03T20:00:00Z')
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString()

const healthy: JobHealthInputs = {
  syncRuns: [{ source: 'cron', status: 'ok', started_at: hoursAgo(12) }],
  wooRun: { started_at: hoursAgo(0.5), mode: 'apply', status: 'ok', message: 'Nothing to change.' },
  customerRun: { started_at: hoursAgo(11), status: 'ok', message: 'Erply created 2' },
  readinessRun: { started_at: hoursAgo(30), status: 'ok', message: '5 to-do item(s), no integration problems.' },
  qbSessionAt: hoursAgo(0.2),
  itemPull: { status: 'done', completed_at: hoursAgo(7), requested_at: hoursAgo(7), error_message: null },
  emails: { failed: 0, fallback: 0, sent: 4, lastAt: hoursAgo(3) },
}
const level = (i: JobHealthInputs, key: string) => jobHealth(i, NOW).find((j) => j.key === key)!

describe('jobHealth', () => {
  it('everything recent and clean reads OK', () => {
    expect(jobHealth(healthy, NOW).map((j) => [j.key, j.level])).toEqual([
      ['erply_sync', 'ok'], ['woo_visibility', 'ok'], ['customer_sync', 'ok'], ['erply_readiness', 'ok'], ['qbwc', 'ok'], ['qb_item_pull', 'ok'], ['emails', 'ok'],
    ])
  })

  it('flags the three problems found 2026-12-03', () => {
    // GitHub dropping the hourly show/hide runs.
    expect(level({ ...healthy, wooRun: { ...healthy.wooRun!, started_at: hoursAgo(20) } }, 'woo_visibility')).toMatchObject({ level: 'warning' })
    // The mail server refusing the sender.
    expect(level({ ...healthy, emails: { failed: 0, fallback: 3, sent: 0, lastAt: hoursAgo(1) } }, 'emails').message).toMatch(/SALES_ALERT_FROM/)
    expect(level({ ...healthy, emails: { failed: 2, fallback: 0, sent: 0, lastAt: hoursAgo(1) } }, 'emails')).toMatchObject({ level: 'warning' })
    // The customer sync switched off.
    expect(level({ ...healthy, customerRun: { started_at: hoursAgo(11), status: 'off', message: 'Turned off: SYNC_CUSTOMERS_ENABLED is not true.' } }, 'customer_sync')).toMatchObject({ level: 'off' })
  })

  it('the Web Connector is flagged after two missed check-ins, not one', () => {
    expect(level({ ...healthy, qbSessionAt: hoursAgo(31 / 60) }, 'qbwc').level).toBe('ok')
    const stalled = level({ ...healthy, qbSessionAt: hoursAgo(40 / 60) }, 'qbwc')
    expect(stalled.level).toBe('warning')
    expect(stalled.message).toMatch(/another update in progress/)
  })

  it('a refused show/hide run asks for Apply anyway', () => {
    expect(level({ ...healthy, wooRun: { ...healthy.wooRun!, status: 'refused' } }, 'woo_visibility').message).toMatch(/Apply anyway/)
  })

  it('a job that stopped running is a warning, not a stale OK', () => {
    expect(level({ ...healthy, customerRun: { ...healthy.customerRun!, started_at: hoursAgo(30) } }, 'customer_sync').level).toBe('warning')
    expect(level({ ...healthy, qbSessionAt: hoursAgo(2) }, 'qbwc').message).toMatch(/QuickBooks PC/)
    expect(level({ ...healthy, itemPull: { ...healthy.itemPull!, completed_at: hoursAgo(50) } }, 'qb_item_pull').level).toBe('warning')
    expect(level({ ...healthy, syncRuns: [{ source: 'cron', status: 'ok', started_at: hoursAgo(40) }] }, 'erply_sync').level).toBe('warning')
  })

  it('no data yet is its own state', () => {
    const empty: JobHealthInputs = { syncRuns: [], wooRun: null, customerRun: null, readinessRun: null, qbSessionAt: null, itemPull: null, emails: { failed: 0, fallback: 0, sent: 0, lastAt: null } }
    expect(jobHealth(empty, NOW).every((j) => j.level === 'unknown')).toBe(true)
  })

  it('show/hide in dry mode reads Off', () => {
    expect(level({ ...healthy, wooRun: { ...healthy.wooRun!, mode: 'dry' } }, 'woo_visibility').level).toBe('off')
  })
})

describe('jobHealth: Erply readiness', () => {
  it('red on an integration problem or a missed week, OK otherwise', () => {
    expect(level({ ...healthy, readinessRun: { started_at: hoursAgo(30), status: 'error', message: '1 integration problem(s): Retail (list 8) ...' } }, 'erply_readiness').level).toBe('warning')
    expect(level({ ...healthy, readinessRun: { ...healthy.readinessRun!, started_at: hoursAgo(9 * 24) } }, 'erply_readiness').level).toBe('warning')
    expect(level(healthy, 'erply_readiness').level).toBe('ok')
  })
})

describe('jobHealth: backup completeness, clean-up, QuickBooks pulls', () => {
  const backup = (over: Partial<NonNullable<JobHealthInputs['backupRun']>> = {}) => ({ started_at: hoursAgo(9), status: 'ok', message: '47 tables, 120,000 rows, 9.1 MB', details: { tables: 47, skipped: [] }, ...over })

  it('a backup missing tables is red and names them', () => {
    expect(level({ ...healthy, backupRun: backup(), backupExpected: 47 }, 'backup').level).toBe('ok')
    const short = level({ ...healthy, backupRun: backup({ details: { tables: 46, skipped: ['rep_code_answers'] } }), backupExpected: 47 }, 'backup')
    expect(short.level).toBe('warning')
    expect(short.message).toBe('Saved 46 of 47 tables; not in the database: rep_code_answers (a migration not run?).')
    // Older rows have no details: the count comes from the message.
    expect(level({ ...healthy, backupRun: backup({ details: null, message: '35 tables, 90,000 rows, 7.0 MB' }), backupExpected: 47 }, 'backup').message).toMatch(/^Saved 35 of 47 tables\.$/)
  })

  it('clean-up: OK with what it removed, red when it failed or stopped, Off when turned off', () => {
    const c = (at: number, summary: string) => ({ at: hoursAgo(at), summary })
    expect(level({ ...healthy, cleanup: c(9, 'qb_sessions 6,412; analytics_events 0; audit_log 0') }, 'cleanup')).toMatchObject({ level: 'ok', message: 'Removed old rows: qb_sessions 6,412; analytics_events 0; audit_log 0.' })
    expect(level({ ...healthy, cleanup: c(9, 'qb_sessions 10; audit_log failed (timeout)') }, 'cleanup').level).toBe('warning')
    expect(level({ ...healthy, cleanup: c(40, 'qb_sessions 10') }, 'cleanup').level).toBe('warning')
    expect(level({ ...healthy, cleanup: null }, 'cleanup').level).toBe('unknown')
    expect(level({ ...healthy, cleanup: null, cleanupOff: true }, 'cleanup').level).toBe('off')
    // Not checked (older callers): no row at all.
    expect(jobHealth(healthy, NOW).some((j) => j.key === 'cleanup')).toBe(false)
  })

  it('pulls: weekly ones overdue after 8 days, the on-request customer pull after a month, stuck or failed ones red', () => {
    const p = (over: Partial<PullState> = {}): PullState => ({ status: 'done', completed_at: hoursAgo(24), requested_at: hoursAgo(25), error_message: null, ...over })
    const pulls = (over: Partial<NonNullable<JobHealthInputs['qbPulls']>> = {}) => ({ ...healthy, qbPulls: { invoices: p(), repNames: p(), customers: p(), ...over } })
    expect(['qb_invoice_pull', 'qb_rep_names', 'qb_customer_pull'].map((k) => level(pulls(), k).level)).toEqual(['ok', 'ok', 'ok'])
    expect(level(pulls({ invoices: p({ completed_at: hoursAgo(9 * 24) }) }), 'qb_invoice_pull').level).toBe('warning')
    expect(level(pulls({ customers: p({ completed_at: hoursAgo(20 * 24) }) }), 'qb_customer_pull').level).toBe('ok')
    expect(level(pulls({ customers: p({ completed_at: hoursAgo(40 * 24) }) }), 'qb_customer_pull').message).toMatch(/pull again/)
    expect(level(pulls({ repNames: p({ status: 'error', error_message: 'statusCode 1000' }) }), 'qb_rep_names').message).toBe('Last pull failed: statusCode 1000.')
    expect(level(pulls({ invoices: p({ status: 'requested', requested_at: hoursAgo(2) }) }), 'qb_invoice_pull').level).toBe('ok')
    expect(level(pulls({ invoices: p({ status: 'in_progress', requested_at: hoursAgo(30) }) }), 'qb_invoice_pull').message).toMatch(/Is Web Connector running/)
    expect(level(pulls({ customers: null }), 'qb_customer_pull').level).toBe('unknown')
    expect(pullHealth(p({ completed_at: null, status: 'idle' }), 168, 'weekly', NOW).level).toBe('unknown')
  })
})

describe('jobHealth: register sales watch (reorder plan, phase 3 signal)', () => {
  const run = (documents: number, o: Partial<NonNullable<JobHealthInputs['registerRun']>> = {}) => ({
    started_at: hoursAgo(30), status: 'ok', message: documents ? `${documents} register sale(s), 40 pieces in 30 days (latest 2027-01-04).` : 'No register sales in 30 days.', details: { documents }, ...o,
  })
  it('no register sales: ok; any: a warning that says what to do', () => {
    expect(level({ ...healthy, registerRun: run(0) }, 'register_sales').level).toBe('ok')
    const w = level({ ...healthy, registerRun: run(3) }, 'register_sales')
    expect(w.level).toBe('warning')
    expect(w.message).toMatch(/^3 register sale\(s\).*time to add in-store sales/)
  })
  it('never ran: unknown; stale over 8 days or failed: warning; no Erply: off; not checked: no line', () => {
    expect(level({ ...healthy, registerRun: null }, 'register_sales').level).toBe('unknown')
    expect(level({ ...healthy, registerRun: run(0, { started_at: hoursAgo(9 * 24) }) }, 'register_sales').level).toBe('warning')
    expect(level({ ...healthy, registerRun: run(0, { status: 'error', message: 'Check failed: Erply HTTP 500' }) }, 'register_sales').message).toBe('Check failed: Erply HTTP 500')
    expect(level({ ...healthy, registerRun: run(0, { status: 'off', message: 'Erply is not configured.' }) }, 'register_sales').level).toBe('off')
    expect(jobHealth(healthy, NOW).some((j) => j.key === 'register_sales')).toBe(false)
  })
})
