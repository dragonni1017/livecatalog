import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { inviteEmail, inviteLink } from '@/lib/customer-invite'

// POST /admin/api/customers/invite with a fake Supabase (DB + auth admin) and
// a fake mailer: who gets created, what link is sent, what's refused.

const state = vi.hoisted(() => ({
  profile: null as Record<string, unknown> | null,
  recentInvite: false,
  users: [] as { email: string; app_metadata?: Record<string, unknown>; last_sign_in_at?: string | null }[],
  created: [] as Record<string, unknown>[],
  links: [] as Record<string, unknown>[],
  mails: [] as Record<string, unknown>[],
  audits: [] as Record<string, unknown>[],
  smtp: true,
}))

vi.mock('../lib/auth-server', () => ({ getActorEmail: async () => 'boss@example.com' }))
vi.mock('../lib/audit', () => ({ logAudit: async (a: Record<string, unknown>) => { state.audits.push(a) } }))
vi.mock('../lib/email', () => ({
  isSmtpConfigured: () => state.smtp,
  sendMail: async (m: Record<string, unknown>) => { state.mails.push(m); return 'sent' },
}))
vi.mock('../lib/supabase', () => ({
  getAdminClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'neq', 'gte', 'order']) q[m] = () => q
      q.limit = async () => ({ data: table === 'email_log' && state.recentInvite ? [{ id: 1 }] : [], error: null })
      q.maybeSingle = async () => ({
        data: table === 'customers' ? state.profile : table === 'price_tiers' ? { label: 'Wholesale', active: true } : null,
        error: null,
      })
      return q
    },
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: state.users }, error: null }),
        createUser: async (u: Record<string, unknown>) => { state.created.push(u); return { data: { user: { id: 'new' } }, error: null } },
        generateLink: async (l: Record<string, unknown>) => { state.links.push(l); return { data: { properties: { hashed_token: 'hashed-123' } }, error: null } },
      },
    },
  }),
}))

import { POST } from '../app/admin/api/customers/invite/route'
const post = (body: unknown) => POST(new NextRequest('https://lyusa.app/admin/api/customers/invite', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  state.profile = { email: 'buyer@shop.com', name: 'Pat', price_tier_code: 'wholesale' }
  state.recentInvite = false
  state.users = []
  state.created = []
  state.links = []
  state.mails = []
  state.audits = []
  state.smtp = true
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('/admin/api/customers/invite', () => {
  it('no account yet: creates a confirmed customer (no role) and emails a set-password link', async () => {
    const res = await post({ email: ' Buyer@Shop.com ' })
    expect(await res.json()).toEqual({ mode: 'created' })
    expect(state.created).toHaveLength(1)
    expect(state.created[0]).toMatchObject({ email: 'buyer@shop.com', email_confirm: true })
    expect(state.created[0]).not.toHaveProperty('app_metadata') // customer = no role, like self-registration
    expect(String(state.created[0].password).length).toBeGreaterThanOrEqual(24)
    expect(state.links).toEqual([{ type: 'recovery', email: 'buyer@shop.com' }])
    const mail = state.mails[0] as { kind: string; to: string; text: string; subject: string }
    expect(mail.kind).toBe('customer_invite')
    expect(mail.to).toBe('buyer@shop.com')
    expect(mail.text).toContain('https://lyusa.app/reset-password?token_hash=hashed-123&type=recovery')
    expect(mail.text).toContain('Wholesale pricing')
    expect(mail.text).not.toMatch(/\$\d/)
    expect(state.audits[0]).toMatchObject({ action: 'customer_invited', entity_label: 'buyer@shop.com', performed_by: 'boss@example.com' })
  })

  it('existing customer account: creates nothing, sends a set/reset-password link', async () => {
    state.users = [{ email: 'BUYER@shop.com', last_sign_in_at: null }]
    const res = await post({ email: 'buyer@shop.com' })
    expect(await res.json()).toEqual({ mode: 'existing' })
    expect(state.created).toEqual([])
    expect((state.mails[0] as { subject: string }).subject).toMatch(/Set your password/)
    expect(state.audits[0]).toMatchObject({ action: 'customer_password_link_sent' })
  })

  it('refuses admin and rep accounts without touching them', async () => {
    for (const role of ['admin', 'rep']) {
      state.users = [{ email: 'buyer@shop.com', app_metadata: { role } }]
      const res = await post({ email: 'buyer@shop.com' })
      expect(res.status).toBe(400)
    }
    expect(state.created).toEqual([])
    expect(state.links).toEqual([])
    expect(state.mails).toEqual([])
  })

  it('refuses a repeat within the window, and emails with no profile', async () => {
    state.recentInvite = true
    expect((await post({ email: 'buyer@shop.com' })).status).toBe(429)
    state.recentInvite = false
    state.profile = null
    expect((await post({ email: 'buyer@shop.com' })).status).toBe(404)
    expect(state.created).toEqual([])
    expect(state.mails).toEqual([])
  })

  it('refuses a bad email, and when email sending is not set up', async () => {
    expect((await post({ email: 'nope' })).status).toBe(400)
    state.smtp = false
    expect((await post({ email: 'buyer@shop.com' })).status).toBe(503)
    expect(state.created).toEqual([])
  })
})

describe('invite email', () => {
  it('link is the reset page with token_hash (opens on any device)', () => {
    expect(inviteLink('https://lyusa.app/', 'a b')).toBe('https://lyusa.app/reset-password?token_hash=a%20b&type=recovery')
  })
  it('greets by a name-shaped name only, and leaves out the tier when there is none', () => {
    const e = inviteEmail({ mode: 'created', name: 'Click http://evil.example now please friend', tierLabel: null, link: 'L' })
    expect(e.text.startsWith('Hi there,')).toBe(true)
    expect(e.text).not.toContain('pricing, so')
  })
})
