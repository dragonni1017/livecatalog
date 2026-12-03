import { describe, expect, it } from 'vitest'
import { setupSteps, type SetupInputs } from '@/lib/setup-steps'

const done: SetupInputs = {
  missingMigrations: [],
  wooRefused: null,
  erplyCustomersCopied: true,
  skipListSeeded: true,
  testEmailSent: true,
  emailFallbackRecent: 0,
  readinessRan: true,
  env: { syncCustomers: true, webhookToken: true, adminTotp: true },
}
const ids = (i: Partial<SetupInputs>) => setupSteps({ ...done, ...i }).map((s) => s.id)

describe('setupSteps', () => {
  it('nothing to do once everything is done', () => {
    expect(setupSteps(done)).toEqual([])
  })

  it('the state on 2026-12-03', () => {
    const steps = setupSteps({
      ...done,
      wooRefused: { publish: 200, draft: 0 },
      erplyCustomersCopied: false,
      testEmailSent: false,
      readinessRan: false,
      env: { syncCustomers: false, webhookToken: false, adminTotp: false },
    })
    expect(steps.filter((s) => !s.optional).map((s) => s.id)).toEqual(['woo-apply-anyway', 'erply-customers-refresh', 'email-test', 'readiness-run', 'customer-sync-on'])
    expect(steps.filter((s) => s.optional).map((s) => s.id)).toEqual(['admin-2fa', 'erply-webhook'])
    expect(steps[0].title).toBe('Approve ly-usa.com changes: publish 200 products')
  })

  it('a missing migration hides the steps that need its table', () => {
    expect(ids({ missingMigrations: ['0086_erply_customers'], erplyCustomersCopied: false })).toEqual(['migration-0086_erply_customers'])
    expect(ids({ missingMigrations: ['0087_email_log'], testEmailSent: false })).toEqual(['migration-0087_email_log'])
  })

  it('a refused sender replaces "send a test"', () => {
    expect(ids({ testEmailSent: false, emailFallbackRecent: 3 })).toEqual(['email-sender'])
  })

  it('the skip list is only asked for while the customer sync is off', () => {
    expect(ids({ skipListSeeded: false, env: { ...done.env, syncCustomers: false } })).toEqual(['skip-list-seed', 'customer-sync-on'])
    expect(ids({ skipListSeeded: false })).toEqual([])
  })

  it('a refused run over the draft limit says hide', () => {
    expect(setupSteps({ ...done, wooRefused: { publish: 0, draft: 300 } })[0].title).toBe('Approve ly-usa.com changes: hide 300 products')
  })
})
