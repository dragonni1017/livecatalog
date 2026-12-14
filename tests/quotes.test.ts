import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// Rep quotes (migration 0117): a saved order shared at /quote/<token>,
// priced like the rep's checkout, answered by the customer.

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; app_metadata: { role?: string } },
  saved: [] as Row[],
  items: [] as Row[],
  products: [] as Row[],
  tiers: [] as Row[],
  audits: [] as Row[],
  mails: [] as Row[],
  missingCols: false,
}))

vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => st.user }))
vi.mock('../lib/audit', () => ({ logAudit: async (e: Row) => { st.audits.push(e) } }))
vi.mock('../lib/email', () => ({ isSmtpConfigured: () => true, sendMail: async (m: Row) => { st.mails.push(m); return 'sent' } }))
vi.mock('../lib/rate-limit', () => ({ clientIp: () => '1.1.1.1', createRateLimiter: () => ({ hit: async () => true }) }))
vi.mock('../lib/supabase', () => {
  const QUOTE_COLS = ['share_token', 'quote_snapshot', 'customer_response', 'shared_at']
  const tables = () => ({ saved_orders: st.saved, saved_order_items: st.items, products: st.products, price_tiers: st.tiers }) as Record<string, Row[]>
  const from = (t: string) => {
    let op = 'select'
    let cols = ''
    let payload: Row | null = null
    const filters: ((r: Row) => boolean)[] = []
    const run = () => {
      const touches = (op === 'select' && QUOTE_COLS.some((c) => cols.includes(c))) || (payload && QUOTE_COLS.some((c) => c in payload!)) || false
      if (t === 'saved_orders' && st.missingCols && touches) return { data: null, error: { code: '42703', message: 'no column' } }
      const hit = (tables()[t] ?? []).filter((r) => filters.every((f) => f(r)))
      if (op === 'update') hit.forEach((r) => Object.assign(r, payload))
      return { data: hit.map((r) => ({ ...r })), error: null }
    }
    const b: Record<string, unknown> = {
      select: (c?: string) => { cols = c ?? '*'; return b },
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
      in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return b },
      is: (k: string, v: unknown) => { filters.push((r) => (v === null ? r[k] == null : r[k] === v)); return b },
      order: () => b, limit: () => b,
      update: (p: Row) => { op = 'update'; payload = p; return b },
      maybeSingle: async () => { const r = run(); return { ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data } },
      single: async () => { const r = run(); return { ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data } },
      then: (res: (v: unknown) => void) => res(run()),
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})

const rep = { id: 'u-rep', email: 'rep@ly-usa.com', app_metadata: { role: 'rep' } }
const prod = (id: string, sku: string, price: number, extra: Row = {}) => ({ id, sku, name: `Item ${sku} - 12/pk 10bx/cs cs.120`, image_url: null, price_cents: price, case_price_cents: null, stock_qty: 1000, is_active: true, manually_hidden: false, volume_tiers: null, ...extra })

beforeEach(() => {
  st.user = rep
  st.saved = [{
    id: '00000000-0000-4000-8000-000000000001', owner_user_id: 'u-rep', owner_email: 'rep@ly-usa.com', owner_role: 'rep', label: 'Pat’s spring order',
    customer_email: 'pat@x.com', contact: { company: 'Pat Florist' }, notes: null, po_number: null, required_ship_date: null,
    tier_code: 'WHOLESALE', promo_code: null, created_at: '2026-12-01', updated_at: '2026-12-01', submitted_at: null, submitted_reference: null,
    share_token: null, shared_at: null, quote_snapshot: null, customer_response: null, customer_response_at: null, customer_message: null,
  }]
  st.items = [
    { saved_order_id: '00000000-0000-4000-8000-000000000001', product_id: 'p1', qty: 24, unit: 'pack', unit_size: 12, custom_price_cents: null, position: 0 },
    { saved_order_id: '00000000-0000-4000-8000-000000000001', product_id: 'p2', qty: 12, unit: 'pc', unit_size: null, custom_price_cents: 150, position: 1 },
    { saved_order_id: '00000000-0000-4000-8000-000000000001', product_id: 'p3', qty: 5, unit: 'pc', unit_size: null, custom_price_cents: null, position: 2 },
  ]
  st.products = [prod('p1', 'A1', 1000), prod('p2', 'B2', 400), prod('p3', 'C3', 300, { manually_hidden: true })]
  st.tiers = [{ code: 'WHOLESALE', label: 'Wholesale', discount_percent: 20, case_multiplier: null, active: true }]
  st.audits = []
  st.mails = []
  st.missingCols = false
})

describe('quote helpers', () => {
  it('tokens are 32 url-safe chars; answers are checked', async () => {
    const { newShareToken, isShareToken, parseResponse } = await import('../lib/quotes')
    const t = newShareToken()
    expect(isShareToken(t)).toBe(true)
    expect(newShareToken()).not.toBe(t)
    expect(isShareToken('short')).toBe(false)
    expect(isShareToken('../../etc/passwd' + 'x'.repeat(16))).toBe(false)
    expect(parseResponse({ response: 'approved' })).toEqual({ response: 'approved', message: null })
    expect(parseResponse({ response: 'changes', message: '  ' })).toHaveProperty('error')
    expect(parseResponse({ response: 'changes', message: 'More red' })).toEqual({ response: 'changes', message: 'More red' })
    expect(parseResponse({ response: 'maybe' })).toHaveProperty('error')
    expect(parseResponse({ response: 'approved', message: 'x'.repeat(1001) })).toHaveProperty('error')
  })
})

describe('POST /api/saved-orders/[id]/share', () => {
  const share = async (action: unknown, id = '00000000-0000-4000-8000-000000000001') => {
    const { POST } = await import('../app/api/saved-orders/[id]/share/route')
    const res = await POST(new NextRequest(`http://x/api/saved-orders/${id}/share`, { method: 'POST', body: JSON.stringify({ action }) }), { params: Promise.resolve({ id }) })
    return { status: res.status, body: await res.json() }
  }

  it('prices with the saved tier, keeps a hand price, leaves hidden lines out, stores a link', async () => {
    const r = await share('share')
    expect(r.status).toBe(200)
    const snap = st.saved[0].quote_snapshot as { lines: Row[]; subtotal_cents: number; tier_label: string; unavailable: string[] }
    expect(snap.lines.map((l) => [l.sku, l.qty, l.unit, l.unit_price_cents, l.line_total_cents])).toEqual([
      ['A1', 24, 'pack', 800, 19200], // $10.00 less Wholesale 20%
      ['B2', 12, 'pc', 150, 1800], // rep's hand price
    ])
    expect(snap.subtotal_cents).toBe(21000)
    expect(snap.tier_label).toBe('Wholesale')
    expect(snap.unavailable).toEqual(['Item C3 - 12/pk 10bx/cs cs.120'])
    expect(r.body.url).toBe(`/quote/${st.saved[0].share_token}`)
    expect(st.audits[0]).toMatchObject({ action: 'quote_shared', entity_id: '00000000-0000-4000-8000-000000000001' })
  })

  it('sharing again keeps the link, refreshes prices and clears an old answer; stop turns it off', async () => {
    await share('share')
    const token = st.saved[0].share_token
    st.saved[0].customer_response = 'changes'
    st.products[0].price_cents = 2000
    await share('share')
    expect(st.saved[0].share_token).toBe(token)
    expect(st.saved[0].customer_response).toBeNull()
    expect((st.saved[0].quote_snapshot as { lines: Row[] }).lines[0].unit_price_cents).toBe(1600)
    await share('stop')
    expect(st.saved[0].share_token).toBeNull()
  })

  it('only the rep who saved it: signed out 401, customer 403, someone else 404; placed 409; before 0117 409', async () => {
    st.user = null
    expect((await share('share')).status).toBe(401)
    st.user = { id: 'u-cust', email: 'pat@x.com', app_metadata: {} }
    expect((await share('share')).status).toBe(403)
    st.user = { id: 'u-other', email: 'other@ly-usa.com', app_metadata: { role: 'rep' } }
    expect((await share('share')).status).toBe(404)
    st.user = rep
    expect((await share('delete')).status).toBe(400)
    st.missingCols = true
    expect((await share('share')).status).toBe(409)
    st.missingCols = false
    st.saved[0].submitted_at = '2026-12-09'
    expect((await share('share')).status).toBe(409)
    expect(st.saved[0].share_token).toBeNull()
  })

  it('with the case break on: full cases at the case price, never on a hand-priced line', async () => {
    vi.stubEnv('CASE_BREAK_PRICING', '1')
    st.items[0].qty = 132 // 1 case of 120 + 12
    st.products[0].case_price_cents = 600
    st.products[1].case_price_cents = 100
    st.items[1].qty = 120
    await share('share')
    vi.unstubAllEnvs()
    const snap = st.saved[0].quote_snapshot as { lines: Row[] }
    expect(snap.lines.map((l) => [l.sku, l.unit_price_cents, l.line_total_cents])).toEqual([
      ['A1', 800, 120 * 600 + 12 * 800],
      ['B2', 150, 120 * 150],
    ])
  })
})

describe('POST /api/quotes/[token]/respond', () => {
  const TOKEN = 'A'.repeat(32)
  const respond = async (body: unknown, token = TOKEN) => {
    const { POST } = await import('../app/api/quotes/[token]/respond/route')
    const res = await POST(new NextRequest(`http://x/api/quotes/${token}/respond`, { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ token }) })
    return { status: res.status, body: await res.json() }
  }

  it('saves the answer and emails the rep who shared it', async () => {
    st.saved[0].share_token = TOKEN
    const r = await respond({ response: 'changes', message: 'Make it 4 packs' })
    expect(r.status).toBe(200)
    expect(st.saved[0]).toMatchObject({ customer_response: 'changes', customer_message: 'Make it 4 packs' })
    expect(st.mails[0]).toMatchObject({ kind: 'quote_response', to: 'rep@ly-usa.com', subject: 'Changes requested: Pat’s spring order' })
    expect(String(st.mails[0].text)).toContain('Pat Florist asked for changes')
    expect(st.audits[0]).toMatchObject({ action: 'quote_changes_requested', entity_id: '00000000-0000-4000-8000-000000000001' })
  })

  it('unknown or malformed link 404; bad answer 400; already placed 409; nothing saved', async () => {
    expect((await respond({ response: 'approved' })).status).toBe(404)
    expect((await respond({ response: 'approved' }, 'nope')).status).toBe(404)
    st.saved[0].share_token = TOKEN
    expect((await respond({ response: 'yes' })).status).toBe(400)
    st.saved[0].submitted_at = '2026-12-09'
    expect((await respond({ response: 'approved' })).status).toBe(409)
    expect(st.saved[0].customer_response).toBeNull()
    expect(st.mails).toEqual([])
  })
})
