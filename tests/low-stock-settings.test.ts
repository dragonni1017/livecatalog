import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// Low-stock alert settings in the admin (migration 0114, lib/alert-settings.ts):
// default threshold and recipients, falling back to the env vars.

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({
  settings: null as Row | null,
  missingCols: false,
  products: [] as Row[],
  updates: [] as { values: Row; skus: string[] }[],
  audits: [] as Row[],
  mails: [] as Row[],
}))
vi.mock('../lib/email', () => ({ isSmtpConfigured: () => true, isEmailConfigured: () => true, sendMail: async (m: Row) => { st.mails.push(m) } }))
vi.mock('../lib/audit', () => ({ logAudit: async (e: Row) => { st.audits.push(e) } }))
vi.mock('../lib/auth-server', () => ({ getActorEmail: async () => 'boss@ly-usa.com' }))
vi.mock('../lib/supabase', () => {
  const from = (table: string) => {
    let cols = ''
    if (table === 'alert_settings') {
      const b: Record<string, unknown> = {
        select: (c: string) => { cols = c; return b },
        eq: () => b,
        maybeSingle: async () =>
          st.missingCols && /threshold|recipients/.test(cols)
            ? { data: null, error: { code: '42703', message: 'column does not exist' } }
            : { data: st.settings, error: null },
        upsert: async (row: Row) => { st.settings = { ...(st.settings ?? {}), ...row }; return { error: null } },
      }
      return b
    }
    return {
      select: () => ({ eq: async () => ({ data: st.products, error: null }) }),
      update: (values: Row) => ({ in: async (_c: string, skus: string[]) => { st.updates.push({ values, skus }); return { error: null } } }),
    }
  }
  return { getAdminClient: () => ({ from }) }
})

const S = await import('../lib/alert-settings')
const { checkLowStockAndNotify } = await import('../lib/low-stock-alert')
const { getAdminClient } = await import('../lib/supabase')
const { PATCH } = await import('../app/admin/api/alert-settings/route')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = getAdminClient() as any
const patch = (body: unknown) => PATCH(new NextRequest('http://x/admin/api/alert-settings', { method: 'PATCH', body: JSON.stringify(body) }))

beforeEach(() => {
  st.settings = { id: 1, low_stock_email_enabled: true, low_stock_threshold: null, low_stock_recipients: null }
  st.missingCols = false
  st.products = [
    { sku: 'A', name: 'Seven left', stock_qty: 7, low_stock_threshold: null, low_stock_alerted: false },
    { sku: 'B', name: 'Two left, own threshold 1', stock_qty: 2, low_stock_threshold: 1, low_stock_alerted: false },
    { sku: 'C', name: 'Forty left', stock_qty: 40, low_stock_threshold: null, low_stock_alerted: false },
  ]
  st.updates = []
  st.audits = []
  st.mails = []
  process.env.REORDER_ALERT_TO = 'env@ly-usa.com'
  delete process.env.REORDER_THRESHOLD
})

describe('parsing', () => {
  it('threshold: whole numbers 0..100000, empty = env', () => {
    expect([S.parseThreshold(10), S.parseThreshold('0'), S.parseThreshold(''), S.parseThreshold(null)]).toEqual([{ value: 10 }, { value: 0 }, { value: null }, { value: null }])
    for (const bad of [-1, 2.5, '7x', 100001, true]) expect(S.parseThreshold(bad)).toHaveProperty('error')
  })
  it('recipients: up to 5 addresses, any separator, lower-cased and de-duplicated; empty = env', () => {
    expect(S.parseRecipients(' A@ly-usa.com; b@ly-usa.com,a@LY-usa.com ')).toEqual({ value: 'a@ly-usa.com, b@ly-usa.com' })
    expect(S.parseRecipients('  ')).toEqual({ value: null })
    expect(S.parseRecipients('a@ly-usa.com, nope')).toEqual({ error: '"nope" isn\'t an email address.' })
    expect(S.parseRecipients('a@x.co b@x.co c@x.co d@x.co e@x.co f@x.co')).toHaveProperty('error')
  })
  it('effective settings: admin values win, else env, else 5 / nobody', () => {
    expect(S.effectiveSettings({ low_stock_threshold: 3, low_stock_recipients: 'a@x.co' }, true)).toMatchObject({ threshold: 3, thresholdFromAdmin: true, recipients: ['a@x.co'], recipientsFromAdmin: true, enabled: true })
    process.env.REORDER_THRESHOLD = '8'
    expect(S.effectiveSettings(null, false)).toMatchObject({ threshold: 8, thresholdFromAdmin: false, recipients: ['env@ly-usa.com'], recipientsFromAdmin: false })
    delete process.env.REORDER_THRESHOLD
    delete process.env.REORDER_ALERT_TO
    expect(S.effectiveSettings(null, true)).toMatchObject({ threshold: 5, recipients: [] })
  })
})

describe('the alert uses them', () => {
  it('default 5 from env: only nothing at 7; product B uses its own threshold 1', async () => {
    expect(await checkLowStockAndNotify(db)).toEqual({ alerted: 0 })
    expect(st.mails).toEqual([])
  })

  it('admin default 10 and recipients: A (7) alerts, B keeps its own 1, sent to the admin list', async () => {
    st.settings = { ...st.settings, low_stock_threshold: 10, low_stock_recipients: 'buyer@ly-usa.com, boss@ly-usa.com' }
    expect(await checkLowStockAndNotify(db)).toEqual({ alerted: 1 })
    expect(st.mails[0]).toMatchObject({ to: 'buyer@ly-usa.com, boss@ly-usa.com' })
    expect(String(st.mails[0].text)).toContain('A — Seven left: 7 left (threshold: 10)')
    expect(st.updates.find((u) => u.values.low_stock_alerted === true)?.skus).toEqual(['A'])
  })

  it('nobody to send to: skipped, nothing marked', async () => {
    delete process.env.REORDER_ALERT_TO
    expect(await checkLowStockAndNotify(db)).toEqual({ skipped: 'email not configured' })
    expect(st.updates).toEqual([])
  })

  it('before migration 0114: env values, switch still read', async () => {
    st.missingCols = true
    process.env.REORDER_THRESHOLD = '10'
    st.settings = { low_stock_email_enabled: false }
    expect(await checkLowStockAndNotify(db)).toEqual({ alerted: 0, emailOff: true })
    expect(st.mails).toEqual([])
  })
})

describe('PATCH /admin/api/alert-settings', () => {
  it('saves the default threshold and recipients, audited with before and after', async () => {
    const res = await patch({ low_stock_threshold: '12', low_stock_recipients: 'Buyer@ly-usa.com' })
    expect(res.status).toBe(200)
    expect(st.settings).toMatchObject({ low_stock_threshold: 12, low_stock_recipients: 'buyer@ly-usa.com' })
    expect(st.audits[0]).toMatchObject({
      action: 'low_stock_settings_changed',
      old_value: 'threshold 5 (env); to env@ly-usa.com (env)',
      new_value: 'threshold 12; to buyer@ly-usa.com',
      performed_by: 'boss@ly-usa.com',
    })
  })

  it('empty fields go back to the env vars', async () => {
    st.settings = { ...st.settings, low_stock_threshold: 12, low_stock_recipients: 'buyer@ly-usa.com' }
    expect((await patch({ low_stock_threshold: null, low_stock_recipients: '' })).status).toBe(200)
    expect(st.settings).toMatchObject({ low_stock_threshold: null, low_stock_recipients: null })
  })

  it('bad values are 400 and change nothing; the on/off switch still works', async () => {
    expect((await patch({ low_stock_threshold: -3 })).status).toBe(400)
    expect((await patch({ low_stock_recipients: 'not-an-email' })).status).toBe(400)
    expect((await patch({})).status).toBe(400)
    expect(st.settings).toMatchObject({ low_stock_threshold: null, low_stock_recipients: null })
    expect((await patch({ low_stock_email_enabled: false })).status).toBe(200)
    expect(st.settings?.low_stock_email_enabled).toBe(false)
  })

  it('before migration 0114 the new fields say to run it', async () => {
    st.missingCols = true
    expect((await patch({ low_stock_threshold: 3 })).status).toBe(503)
  })
})
