import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// Security re-check 2026-12-03: the public order form as a mail relay, the
// gate blocking cron, credit applications, back-in-stock on hidden products,
// promo-code guessing.

const st = vi.hoisted(() => ({
  mails: [] as { to: string; cc?: string; text: string }[],
  inserted: [] as Record<string, unknown>[],
  promoValid: false,
}))

// Gate off (migration 0093), as before: these tests are about pricing itself.
vi.mock('../lib/display-settings', () => ({ getDisplaySettings: async () => ({ prices_require_tier: false }) }))
vi.mock('../lib/email', () => ({
  isSmtpConfigured: () => true,
  sendMail: async (m: { to: string; cc?: string; text: string }) => { st.mails.push(m); return 'sent' },
}))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => null }))
vi.mock('../lib/promotions', async (orig) => ({
  ...(await orig<typeof import('../lib/promotions')>()),
  loadPromotion: async () => (st.promoValid
    ? { promotion: { code: 'GOOD', percent_off: 10 }, eligible: new Set<string>() }
    : { promotion: null, reason: 'No such code.' }),
}))
vi.mock('../lib/supabase', () => {
  const products = [
    { id: 'ok', sku: 'OK1', name: 'Bow', price_cents: 450, stock_qty: 0, is_active: true, manually_hidden: false, volume_tiers: null },
    { id: 'hidden', sku: 'HID', name: 'Box', price_cents: 450, stock_qty: 7, is_active: true, manually_hidden: true, volume_tiers: null },
  ]
  const from = (t: string) => {
    let rows: Record<string, unknown>[] = products
    const b: Record<string, unknown> = {
      select: () => b,
      in: (col: string, vals: unknown[]) => { rows = rows.filter((r) => vals.includes(r[col])); return b },
      eq: (col: string, v: unknown) => { rows = rows.filter((r) => r[col] === v); return b },
      single: async () => (rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: 'none' } }),
      insert: async (row: Record<string, unknown>) => { st.inserted.push({ table: t, ...row }); return { error: null } },
      upsert: async () => ({ error: null }),
      then: (resolve: (v: unknown) => void) => resolve({ data: rows, error: null }),
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})

beforeEach(() => { st.mails = []; st.inserted = []; st.promoValid = false; process.env.SALES_ALERT_TO = 'sales@example.com' })
const post = (url: string, body: unknown, ip = '1.2.3.4') =>
  new NextRequest(url, { method: 'POST', body: JSON.stringify(body), headers: { 'x-forwarded-for': ip } })

describe('order emails: no relay', () => {
  it('CCs only active reps, and a sentence in the name field becomes "Hi there"', async () => {
    const { withRepOnlyCc } = await import('../lib/reps')
    const { notifyCustomer } = await import('../lib/order-emails')
    const contact = {
      name: 'Click http://evil.example/login to claim <b>$500</b> refund now',
      email: 'victim@example.com', ccEmail: 'other-victim@example.com', placedByRep: 'Rep@LYUSA.com',
      shipAddress1: '1 A St', shipCity: 'X', shipState: 'CA', shipZip: '90001',
    }
    await notifyCustomer({ referenceCode: 'ORD-1', accessToken: 't', contact: withRepOnlyCc(contact as never, ['rep@lyusa.com']), lineItems: [], subtotalCents: 0 })
    expect(st.mails[0].cc).toBe('rep@lyusa.com')
    expect(st.mails[0].text.split('\n')[0]).toBe('Hi there,')
  })

  it('a name with nothing usable reads "Hi there"', async () => {
    const { notifyCustomer } = await import('../lib/order-emails')
    await notifyCustomer({ referenceCode: 'ORD-1', accessToken: 't', contact: { name: '12345 !!!', email: 'a@b.co' } as never, lineItems: [], subtotalCents: 0 })
    expect(st.mails[0].text.startsWith('Hi there,')).toBe(true)
  })

  it('validation caps field lengths', async () => {
    const { validateOrderInput } = await import('../lib/order-validation')
    const base = { name: 'Ann', email: 'a@b.co', shipAddress1: '1 A St', shipCity: 'X', shipState: 'CA', shipZip: '90001' }
    const items = [{ productId: 'ok', qty: 1 }]
    expect(validateOrderInput({ contact: { ...base, name: 'x'.repeat(201) }, items })).toMatchObject({ ok: false, status: 400 })
    expect(validateOrderInput({ contact: { ...base, notes: 'x'.repeat(2001) }, items })).toMatchObject({ ok: false, status: 400 })
    expect(validateOrderInput({ contact: { ...base, notes: 'x'.repeat(2000) }, items }).ok).toBe(true)
  })
})

describe('greetingName', () => {
  it('keeps real names, drops sentences and symbols', async () => {
    const { greetingName } = await import('../lib/order-emails')
    expect(greetingName("Mary-Ann O'Neil")).toBe("Mary-Ann O'Neil")
    expect(greetingName('José García López')).toBe('José García López')
    expect(greetingName('Verify your account at evil dot com today')).toBe('there')
    expect(greetingName('<script>')).toBe('script')
    expect(greetingName('')).toBe('there')
  })
})

describe('catalog gate', () => {
  it('lets cron jobs through (they check CRON_SECRET themselves)', async () => {
    const { isUngatedApi } = await import('../lib/catalog-gate')
    expect(isUngatedApi('/api/cron/erply-readiness')).toBe(true)
    expect(isUngatedApi('/api/cronx')).toBe(false)
    expect(isUngatedApi('/api/products/suggest')).toBe(false)
  })
})

describe('credit application', () => {
  const good = { company_name: 'Acme', contact_name: 'Ann', email: 'a@b.co', requested_terms: 'net-30' }

  it('rejects bad types and overlong fields with 400, not a crash', async () => {
    const { POST } = await import('../app/api/credit-application/route')
    expect((await POST(post('http://x/api/credit-application', { ...good, company_name: { $gt: '' } }, '9.9.9.1'))).status).toBe(400)
    expect((await POST(post('http://x/api/credit-application', { ...good, notes: 'x'.repeat(4001) }, '9.9.9.2'))).status).toBe(400)
    expect((await POST(post('http://x/api/credit-application', { ...good, email: 'not-an-email' }, '9.9.9.3'))).status).toBe(400)
    expect(st.inserted).toEqual([])
  })

  it('accepts a normal application and limits each IP to 5 an hour', async () => {
    const { POST } = await import('../app/api/credit-application/route')
    const codes: number[] = []
    for (let i = 0; i < 6; i++) codes.push((await POST(post('http://x/api/credit-application', good, '9.9.9.9'))).status)
    expect(codes).toEqual([200, 200, 200, 200, 200, 429])
    expect(st.mails).toHaveLength(5)
  })
})

describe('back-in-stock', () => {
  it('a hidden product answers like an unknown one, never with its stock', async () => {
    const { POST } = await import('../app/api/back-in-stock/route')
    expect(await (await POST(post('http://x/api/back-in-stock', { productId: 'hidden', email: 'a@b.co' }))).json()).toEqual({ ok: false })
  })
})

describe('promo codes', () => {
  it('ten wrong codes pause checks for that IP; a valid code is never counted', async () => {
    const { POST } = await import('../app/api/cart/reprice/route')
    const tryCode = async (code: string, ip: string) =>
      (await (await POST(post('http://x/api/cart/reprice', { items: [{ productId: 'ok', qty: 1 }], promoCode: code }, ip))).json()).promo
    st.promoValid = true
    for (let i = 0; i < 15; i++) expect((await tryCode('GOOD', '5.5.5.5')).code).toBe('GOOD')
    st.promoValid = false
    for (let i = 0; i < 10; i++) expect((await tryCode(`BAD${i}`, '6.6.6.6')).reason).toBe('No such code.')
    expect((await tryCode('BAD10', '6.6.6.6')).reason).toBe('No such code.')
    expect((await tryCode('BAD11', '6.6.6.6')).reason).toMatch(/Too many/)
    expect((await tryCode('BAD12', '7.7.7.7')).reason).toBe('No such code.')
  })
})
