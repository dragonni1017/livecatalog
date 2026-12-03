import { describe, expect, it } from 'vitest'
import { jobHealth, type JobHealthInputs } from '@/lib/job-health'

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
