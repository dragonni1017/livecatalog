import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { HONEYPOT_FIELD, parseSignup, signupsCsv } from '../lib/newsletter'

// Footer newsletter signup (migration 0110): the public route and the admin
// list/export/remove route.

const st = vi.hoisted(() => ({
  upserts: [] as { row: Record<string, unknown>; opts: unknown }[],
  rows: [] as { email: string; source: string; created_at: string }[],
  upsertError: null as { message: string } | null,
  audits: [] as Record<string, unknown>[],
}))
vi.mock('../lib/rate-limit', () => ({ createRateLimiter: () => ({ hit: async () => true }), clientIp: () => '203.0.113.9' }))
vi.mock('../lib/audit', () => ({ logAudit: async (e: Record<string, unknown>) => { st.audits.push(e) } }))
vi.mock('../lib/supabase', () => {
  const from = () => {
    let rows = st.rows
    let deleting = false
    const b: Record<string, unknown> = {
      select: () => b,
      order: () => b,
      range: () => b,
      eq: (col: 'email', v: string) => { rows = rows.filter((r) => r[col] === v); return b },
      delete: () => { deleting = true; return b },
      upsert: async (row: Record<string, unknown>, opts: unknown) => { st.upserts.push({ row, opts }); return { error: st.upsertError } },
      then: (resolve: (v: unknown) => void) => {
        if (deleting) st.rows = st.rows.filter((r) => !rows.includes(r))
        resolve({ data: rows, error: null })
      },
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})

const post = (body: unknown) =>
  new NextRequest('http://x/api/newsletter', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  st.upserts = []
  st.rows = []
  st.upsertError = null
  st.audits = []
})

describe('parseSignup', () => {
  it('lower-cases and trims a good email', () => {
    expect(parseSignup({ email: '  Pat@Shop.COM ' })).toEqual({ email: 'pat@shop.com' })
  })
  it.each([[null], ['x'], [{}], [{ email: 'nope' }], [{ email: 42 }], [{ email: { $gt: '' } }], [{ email: `${'a'.repeat(250)}@b.co` }]])(
    'rejects %j',
    (body) => {
      expect(parseSignup(body)).toHaveProperty('error')
    },
  )
  it('a filled honeypot is spam', () => {
    expect(parseSignup({ email: 'pat@shop.com', [HONEYPOT_FIELD]: 'http://spam' })).toEqual({ spam: true })
    expect(parseSignup({ email: 'pat@shop.com', [HONEYPOT_FIELD]: '  ' })).toEqual({ email: 'pat@shop.com' })
  })
})

describe('signupsCsv', () => {
  it('has a header, a date per row, and quotes awkward cells', () => {
    const csv = signupsCsv([
      { email: 'a@b.co', source: 'footer', created_at: '2026-12-09T18:00:00Z' },
      { email: '"x,y"@b.co', source: 'footer', created_at: '2026-12-08T01:00:00Z' },
    ])
    expect(csv).toBe('email,signed_up,source\r\na@b.co,2026-12-09,footer\r\n"""x,y""@b.co",2026-12-08,footer\r\n')
  })
})

describe('POST /api/newsletter', () => {
  it('stores a new email once (duplicates ignored), answering ok', async () => {
    const { POST } = await import('../app/api/newsletter/route')
    const res = await POST(post({ email: 'Pat@Shop.com' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(st.upserts).toEqual([{ row: { email: 'pat@shop.com', source: 'footer' }, opts: { onConflict: 'email', ignoreDuplicates: true } }])
  })
  it('a bad email is 400 and stores nothing', async () => {
    const { POST } = await import('../app/api/newsletter/route')
    expect((await POST(post({ email: 'nope' }))).status).toBe(400)
    expect(st.upserts).toEqual([])
  })
  it('a bot (honeypot filled) gets ok but nothing is stored', async () => {
    const { POST } = await import('../app/api/newsletter/route')
    const res = await POST(post({ email: 'bot@spam.co', [HONEYPOT_FIELD]: 'x' }))
    expect(res.status).toBe(200)
    expect(st.upserts).toEqual([])
  })
  it('a database failure is a 500 with a friendly message', async () => {
    st.upsertError = { message: 'boom' }
    const { POST } = await import('../app/api/newsletter/route')
    const res = await POST(post({ email: 'pat@shop.com' }))
    expect(res.status).toBe(500)
    expect((await res.json()).error).toMatch(/try again/)
  })
})

describe('/admin/api/newsletter', () => {
  it('GET downloads every signup as CSV', async () => {
    st.rows = [{ email: 'a@b.co', source: 'footer', created_at: '2026-12-09T18:00:00Z' }]
    const { GET } = await import('../app/admin/api/newsletter/route')
    const res = await GET()
    expect(res.headers.get('content-type')).toMatch(/text\/csv/)
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="newsletter-signups-\d{4}-\d{2}-\d{2}\.csv"/)
    expect(await res.text()).toContain('a@b.co,2026-12-09,footer')
  })
  it('DELETE removes one and audits it without keeping the full address', async () => {
    st.rows = [{ email: 'pat@shop.com', source: 'footer', created_at: '2026-12-09T18:00:00Z' }]
    const { DELETE } = await import('../app/admin/api/newsletter/route')
    const del = (email: unknown) => DELETE(new NextRequest('http://x/admin/api/newsletter', { method: 'DELETE', body: JSON.stringify({ email }) }))
    expect((await del(' Pat@Shop.com ')).status).toBe(200)
    expect(st.rows).toEqual([])
    expect(st.audits).toEqual([{ action: 'newsletter_signup_removed', entity_type: 'newsletter_signup', entity_label: 'p***@shop.com' }])
    expect((await del('pat@shop.com')).status).toBe(404)
    expect((await del('')).status).toBe(400)
  })
})
