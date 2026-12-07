import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// POST /admin/api/approvals with a fake DB/auth/mailer.
const state = vi.hoisted(() => ({
  users: [] as { email: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown> }[],
  profiles: [] as string[],
  tiers: { wholesale: { code: 'wholesale', label: 'Wholesale', active: true }, old: { code: 'old', label: 'Old', active: false } } as Record<string, { code: string; label: string; active: boolean }>,
  upserts: [] as Record<string, unknown>[],
  audits: [] as Record<string, unknown>[],
  mails: [] as Record<string, unknown>[],
  mailFails: false,
}))
vi.mock('../lib/auth-server', () => ({ getActorEmail: async () => 'boss@example.com' }))
vi.mock('../lib/audit', () => ({ logAudit: async (e: Record<string, unknown>) => { state.audits.push(e) } }))
vi.mock('../lib/reps', () => ({ listActiveRepEmails: async () => ['ann@ly-usa.com'] }))
vi.mock('../lib/email', () => ({
  isSmtpConfigured: () => true,
  sendMail: async (m: Record<string, unknown>) => { if (state.mailFails) throw new Error('smtp down'); state.mails.push(m); return 'sent' },
}))
vi.mock('../lib/supabase', () => ({
  getAdminClient: () => ({
    auth: { admin: { listUsers: async () => ({ data: { users: state.users }, error: null }) } },
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      let code = ''
      q.select = () => q
      q.eq = (_k: string, v: string) => { code = v; return q }
      q.in = async () => ({ data: state.profiles.map((email) => ({ email })), error: null })
      q.maybeSingle = async () => ({ data: table === 'price_tiers' ? state.tiers[code] ?? null : null, error: null })
      q.upsert = (row: Record<string, unknown>) => ({
        select: async () => {
          if (state.profiles.includes(String(row.email))) return { data: [], error: null }
          state.upserts.push(row); state.profiles.push(String(row.email))
          return { data: [{ id: 'c-' + state.upserts.length }], error: null }
        },
      })
      return q
    },
  }),
}))

import { POST } from '../app/admin/api/approvals/route'
const post = (body: unknown) => POST(new NextRequest('http://x/admin/api/approvals', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  state.users = [
    { email: 'new@gmail.com', user_metadata: { name: 'Pat', company: 'Shop' } },
    { email: 'two@gmail.com' },
    { email: 'ann@ly-usa.com', app_metadata: { role: 'rep' } },
  ]
  state.profiles = []
  state.upserts = []; state.audits = []; state.mails = []; state.mailFails = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('/admin/api/approvals', () => {
  it('approves with tier + rep, audit-logs, emails (kind account_approved)', async () => {
    const res = await post({ action: 'approve', tier: 'wholesale', notify: true, items: [{ email: 'New@gmail.com', rep: 'ANN@ly-usa.com' }] })
    const body = await res.json()
    expect(body.results[0]).toMatchObject({ email: 'new@gmail.com', ok: true, emailed: true })
    expect(state.upserts[0]).toMatchObject({ email: 'new@gmail.com', name: 'Pat', company: 'Shop', price_tier_code: 'wholesale', assigned_rep_email: 'ann@ly-usa.com' })
    expect(state.audits[0]).toMatchObject({ action: 'account_approved', entity_label: 'new@gmail.com' })
    expect(state.mails[0]).toMatchObject({ kind: 'account_approved', to: 'new@gmail.com' })
  })

  it('every insert has the same keys', async () => {
    await post({ action: 'approve', tier: 'wholesale', items: [{ email: 'new@gmail.com' }, { email: 'two@gmail.com', rep: 'ann@ly-usa.com' }] })
    expect(new Set(state.upserts.map((r) => Object.keys(r).sort().join(','))).size).toBe(1)
  })

  it('never overwrites an account that got a profile meanwhile', async () => {
    state.profiles = ['new@gmail.com']
    const body = await (await post({ action: 'approve', tier: 'wholesale', items: [{ email: 'new@gmail.com' }] })).json()
    expect(body.results[0]).toMatchObject({ ok: false })
    expect(state.upserts).toEqual([])
  })

  it('rejects an inactive tier and a non-rep sales rep', async () => {
    expect((await post({ action: 'approve', tier: 'old', items: [{ email: 'new@gmail.com' }] })).status).toBe(400)
    expect((await post({ action: 'approve', tier: 'wholesale', items: [{ email: 'new@gmail.com', rep: 'nobody@x.com' }] })).status).toBe(400)
    expect(state.upserts).toEqual([])
  })

  it('refuses staff accounts and unknown emails', async () => {
    const body = await (await post({ action: 'approve', tier: 'wholesale', items: [{ email: 'ann@ly-usa.com' }, { email: 'ghost@x.com' }] })).json()
    expect(body.results.every((r: { ok: boolean }) => !r.ok)).toBe(true)
    expect(state.upserts).toEqual([])
  })

  it('keep-at-standard creates a profile with no tier and the review note; no email', async () => {
    const body = await (await post({ action: 'standard', items: [{ email: 'two@gmail.com' }] })).json()
    expect(body.results[0].ok).toBe(true)
    expect(state.upserts[0]).toMatchObject({ email: 'two@gmail.com', price_tier_code: null, notes: 'reviewed: standard pricing' })
    expect(state.mails).toEqual([])
  })

  it('a failed email still approves, and says so', async () => {
    state.mailFails = true
    const body = await (await post({ action: 'approve', tier: 'wholesale', notify: true, items: [{ email: 'new@gmail.com' }] })).json()
    expect(body.results[0]).toMatchObject({ ok: true, emailed: false })
    expect(body.results[0].message).toMatch(/could not be sent/)
    expect(state.upserts).toHaveLength(1)
  })
})
