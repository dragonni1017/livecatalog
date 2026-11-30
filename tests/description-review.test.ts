import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { parseDescriptionReviewBody } from '@/lib/description-review'

describe('parseDescriptionReviewBody', () => {
  it('reads approve with a tidied description, skip and reopen', () => {
    expect(parseDescriptionReviewBody({ id: 'a', action: 'approve', description: '  Pink   bag.\n ' })).toEqual({ id: 'a', action: 'approve', description: 'Pink bag.' })
    expect(parseDescriptionReviewBody({ id: 'a', action: 'skip' })).toEqual({ id: 'a', action: 'skip' })
    expect(parseDescriptionReviewBody({ id: 'a', action: 'reopen' })).toEqual({ id: 'a', action: 'reopen' })
  })
  it('rejects a missing id, bad action, empty or overlong description', () => {
    expect(parseDescriptionReviewBody({ action: 'skip' })).toHaveProperty('error')
    expect(parseDescriptionReviewBody({ id: 'a', action: 'write' })).toHaveProperty('error')
    expect(parseDescriptionReviewBody({ id: 'a', action: 'approve', description: '  ' })).toHaveProperty('error')
    expect(parseDescriptionReviewBody({ id: 'a', action: 'approve', description: 'x'.repeat(1001) })).toHaveProperty('error')
  })
})

// ── The route, against an in-memory table ────────────────────────────────────

const st = vi.hoisted(() => ({
  items: [] as Record<string, unknown>[],
  products: [] as Record<string, unknown>[],
  log: [] as string[],
}))

vi.mock('../lib/auth-server', () => ({ getActorEmail: async () => 'admin' }))
vi.mock('../lib/audit', () => ({ logAudit: async (e: Record<string, unknown>) => { st.log.push(`audit:${e.action}`) } }))
vi.mock('../lib/supabase', () => {
  const from = (table: string) => {
    const filters: ((r: Record<string, unknown>) => boolean)[] = []
    let patch: Record<string, unknown> | null = null
    const src = () => (table === 'description_review_items' ? st.items : table === 'products' ? st.products : [])
    const run = () => {
      const rows = src().filter((r) => filters.every((f) => f(r)))
      if (patch) { rows.forEach((r) => Object.assign(r, patch)); if (rows.length) st.log.push(`update:${table}`) }
      return rows
    }
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b },
      is: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b },
      update: (p: Record<string, unknown>) => { patch = p; return b },
      insert: async (r: Record<string, unknown>) => { st.log.push(`insert:${table}:${r.action}`); return { error: null } },
      maybeSingle: async () => { const r = src().filter((x) => filters.every((f) => f(x)))[0]; return { data: r ? { ...r } : null, error: null } },
      then: (resolve: (v: unknown) => void) => resolve({ data: run(), error: null }),
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})

const { POST } = await import('../app/admin/api/description-review/route')
const call = (body: unknown) => POST(new NextRequest('http://x/admin/api/description-review', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://real.supabase.co'
  st.items = [{ id: 'd1', batch: 'b', product_id: 'p1', sku: 'S1', status: 'pending' }]
  st.products = [{ id: 'p1', name: 'Pink Bag - 12/pk 20bx/cs cs.240', description: 'Pink Bag - 12/pk 20bx/cs cs.240/cs' }]
  st.log = []
})

describe('POST /admin/api/description-review', () => {
  it('approve: audit row first, then the guarded write, then marks the row', async () => {
    const res = await call({ id: 'd1', action: 'approve', description: 'Pink paper gift bag with rope handles.' })
    expect(res.status).toBe(200)
    expect(st.log).toEqual(['insert:audit_log:product_description_changed', 'update:products', 'update:description_review_items'])
    expect(st.products[0].description).toBe('Pink paper gift bag with rope handles.')
    expect(st.items[0]).toMatchObject({ status: 'approved', decided_description: 'Pink paper gift bag with rope handles.' })
  })

  it('writes over a blank (null) description too', async () => {
    st.products[0].description = null
    expect((await call({ id: 'd1', action: 'approve', description: 'A bag.' })).status).toBe(200)
    expect(st.products[0].description).toBe('A bag.')
  })

  it('refuses when the product already has a real description, writing nothing', async () => {
    st.products[0].description = 'Someone wrote this one by hand.'
    const res = await call({ id: 'd1', action: 'approve', description: 'A bag.' })
    expect(res.status).toBe(409)
    expect(st.log).toEqual([])
    expect(st.items[0].status).toBe('pending')
  })

  it('refuses an already-decided row', async () => {
    st.items[0].status = 'approved'
    expect((await call({ id: 'd1', action: 'approve', description: 'A bag.' })).status).toBe(409)
    expect(st.log).toEqual([])
  })

  it('skip and reopen never write a description', async () => {
    expect((await call({ id: 'd1', action: 'skip' })).status).toBe(200)
    expect(st.items[0].status).toBe('skipped')
    expect((await call({ id: 'd1', action: 'reopen' })).status).toBe(200)
    expect(st.items[0].status).toBe('pending')
    expect(st.products[0].description).toBe('Pink Bag - 12/pk 20bx/cs cs.240/cs')
  })
})
