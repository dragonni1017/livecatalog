import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// PATCH /admin/api/errors: mark resolved / reopen every hour of one error.

const state = vi.hoisted(() => ({ updates: [] as { payload: Record<string, unknown>; filters: [string, unknown][] }[], found: true }))
vi.mock('../lib/auth-server', () => ({ getActorEmail: async () => 'boss@example.com' }))
vi.mock('../lib/supabase', () => ({
  getAdminClient: () => ({
    from: () => {
      const filters: [string, unknown][] = []
      let payload: Record<string, unknown> = {}
      const q = {
        update: (p: Record<string, unknown>) => { payload = p; return q },
        eq: (k: string, v: unknown) => { filters.push([k, v]); return q },
        select: async () => { state.updates.push({ payload, filters }); return { data: state.found ? [{ fingerprint: 'x' }] : [], error: null } },
      }
      return q
    },
  }),
}))

import { PATCH } from '../app/admin/api/errors/route'
const patch = (b: unknown) => PATCH(new NextRequest('http://x/admin/api/errors', { method: 'PATCH', body: JSON.stringify(b) }))
const FP = '0123456789abcdef0123'

beforeEach(() => { state.updates = []; state.found = true })

describe('/admin/api/errors', () => {
  it('marks every hour of the error resolved, recording who', async () => {
    const res = await patch({ fingerprint: FP, action: 'resolve' })
    expect(res.status).toBe(200)
    expect(state.updates[0].payload).toMatchObject({ resolved_by: 'boss@example.com' })
    expect(state.updates[0].filters).toEqual([['fingerprint', FP]])
  })

  it('reopens', async () => {
    await patch({ fingerprint: FP, action: 'reopen' })
    expect(state.updates[0].payload).toEqual({ resolved_at: null, resolved_by: null })
  })

  it('validates input and reports a missing error', async () => {
    expect((await patch({ fingerprint: 'nope', action: 'resolve' })).status).toBe(400)
    expect((await patch({ fingerprint: FP, action: 'delete' })).status).toBe(400)
    state.found = false
    expect((await patch({ fingerprint: FP, action: 'resolve' })).status).toBe(404)
  })
})
