import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// POST /admin/api/customers/backfill creates only what a freshly computed plan
// says (never rows from the client), with every row carrying the same keys.

const state = vi.hoisted(() => ({ upserts: [] as { rows: Record<string, unknown>[]; opts: unknown }[] }))
vi.mock('../lib/auth-server', () => ({ getActorEmail: async () => 'boss@example.com' }))
vi.mock('../lib/audit', () => ({ logAudit: async () => {} }))
vi.mock('../lib/profile-backfill-load', () => ({
  loadProfilePlan: async () => ({
    erplyLoaded: true,
    alreadyHaveProfile: 1,
    skipped: [],
    create: [
      { email: 'a@x.com', name: 'A', company: null, price_tier_code: 'wholesale', assigned_rep_email: 'ann@ly-usa.com', tier_note: '', rep_note: '' },
      { email: 'b@x.com', name: null, company: 'B Co', price_tier_code: null, assigned_rep_email: null, tier_note: '', rep_note: '' },
    ],
  }),
}))
vi.mock('../lib/supabase', () => ({
  getAdminClient: () => ({
    from: () => ({
      upsert: (rows: Record<string, unknown>[], opts: unknown) => {
        state.upserts.push({ rows, opts })
        return { select: async () => ({ data: rows.map((_, i) => ({ id: String(i) })), error: null }) }
      },
    }),
  }),
}))

import { POST } from '../app/admin/api/customers/backfill/route'
const post = (body: unknown) => POST(new NextRequest('http://x/admin/api/customers/backfill', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => { state.upserts = [] })

describe('/admin/api/customers/backfill', () => {
  it('creates only planned accounts, ignoring unknown emails and client-sent fields', async () => {
    const res = await post({ emails: ['A@x.com', 'b@x.com', 'not-planned@x.com'], rows: [{ email: 'a@x.com', price_tier_code: 'exclusive' }] })
    expect(await res.json()).toEqual({ created: 2 })
    const [{ rows, opts }] = state.upserts
    expect(rows.map((r) => r.email)).toEqual(['a@x.com', 'b@x.com'])
    expect(rows[0].price_tier_code).toBe('wholesale') // from the plan, not the client's 'exclusive'
    expect(opts).toEqual({ onConflict: 'email', ignoreDuplicates: true }) // never overwrites
  })

  it('every row carries the same keys (bulk insert rule)', async () => {
    await post({ emails: ['a@x.com', 'b@x.com'] })
    const keys = state.upserts[0].rows.map((r) => Object.keys(r).sort().join(','))
    expect(new Set(keys).size).toBe(1)
  })

  it('needs at least one email; unplanned-only creates nothing', async () => {
    expect((await post({ emails: [] })).status).toBe(400)
    expect(await (await post({ emails: ['zzz@x.com'] })).json()).toMatchObject({ created: 0 })
    expect(state.upserts).toEqual([])
  })
})
