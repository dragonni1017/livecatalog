import { beforeEach, describe, expect, it, vi } from 'vitest'

// GET /api/reps: the checkout's "Placed by (rep)" list. Since 2026-12-08 the
// rep fields show to reps and admin only, so the list of rep emails does too
// (every /api/* route is public; the session check is the only guard).
const st = vi.hoisted(() => ({ user: null as { app_metadata: { role?: string } } | null, listed: 0 }))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => st.user }))
vi.mock('../lib/supabase', () => ({
  getAdminClient: () => ({
    auth: { admin: { listUsers: async () => { st.listed++; return { data: { users: [
      { email: 'Ann@Example.com', app_metadata: { role: 'rep' } },
      { email: 'buyer@example.com', app_metadata: {} },
    ] }, error: null } } } },
  }),
}))

import { GET } from '../app/api/reps/route'

beforeEach(() => { st.user = null; st.listed = 0 })

describe('/api/reps', () => {
  it('refuses guests and customers without reading the user list', async () => {
    for (const user of [null, { app_metadata: {} }, { app_metadata: { role: 'customer' } }]) {
      st.user = user
      const res = await GET()
      expect(res.status).toBe(401)
      expect((await res.json()).reps).toEqual([])
    }
    expect(st.listed).toBe(0)
  })

  it('lists active reps for reps and admin', async () => {
    for (const role of ['rep', 'admin']) {
      st.user = { app_metadata: { role } }
      const res = await GET()
      expect(res.status).toBe(200)
      expect((await res.json()).reps).toEqual(['ann@example.com'])
    }
  })
})
