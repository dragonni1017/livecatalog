import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { capsFromEnv, isShownInCatalog, planVisibility, type CatalogVisibility, type WooVisibility } from '@/lib/woo-visibility'

const cat = (sku: string, o: Partial<CatalogVisibility> = {}): CatalogVisibility => ({ sku, is_active: true, manually_hidden: false, price_cents: 500, ...o })
const woo = (id: number, sku: string, status: string, price: string | number | null = '5.00'): WooVisibility => ({ id, sku, status, price })

describe('planVisibility', () => {
  it('drafts what the catalog hides, is inactive or $0, and publishes what it shows', () => {
    const plan = planVisibility(
      [cat('A'), cat('B', { manually_hidden: true }), cat('C', { is_active: false }), cat('D', { price_cents: 0 }), cat('E'), cat('F', { manually_hidden: true })],
      [woo(1, 'A', 'publish'), woo(2, 'B', 'publish'), woo(3, 'c', 'publish'), woo(4, 'D', 'publish'), woo(5, 'E', 'draft'), woo(6, 'F', 'draft')],
    )
    expect(plan.changes.map((c) => `${c.sku}:${c.to}`)).toEqual(['B:draft', 'c:draft', 'D:draft', 'E:publish'])
    expect(plan.changes.find((c) => c.sku === 'B')?.reason).toBe('hidden in the catalog')
    expect(plan.toDraft).toBe(3)
    expect(plan.toPublish).toBe(1)
    expect(plan.refused).toBeNull()
  })

  it('never leaves a $0 product published, and never publishes one, even if the catalog shows it', () => {
    const plan = planVisibility([cat('A'), cat('B')], [woo(1, 'A', 'publish', '0'), woo(2, 'B', 'draft', '')])
    expect(plan.changes).toEqual([{ wooId: 1, sku: 'A', from: 'publish', to: 'draft', reason: 'priced $0 on WordPress' }])
  })

  it('leaves private, pending, unknown SKUs and products without a SKU alone', () => {
    const plan = planVisibility([cat('A', { manually_hidden: true })], [woo(1, 'A', 'private'), woo(2, 'A', 'pending'), woo(3, 'ZZZ', 'publish'), woo(4, '', 'publish')])
    expect(plan.changes).toEqual([])
    expect(plan.notInCatalog).toBe(1)
  })

  it('refuses the whole run when over a cap', () => {
    const catalog = Array.from({ length: 5 }, (_, i) => cat(`S${i}`, { manually_hidden: true }))
    const w = catalog.map((c, i) => woo(i, c.sku!, 'publish'))
    expect(planVisibility(catalog, w, { maxDraft: 4, maxPublish: 10 }).refused).toMatch(/draft.*limit 4/)
    expect(planVisibility(catalog, w, { maxDraft: 5, maxPublish: 10 }).refused).toBeNull()
  })

  it('reads caps from env, falling back to defaults on bad values', () => {
    expect(capsFromEnv({ WOO_VISIBILITY_MAX_DRAFT: '2500', WOO_VISIBILITY_MAX_PUBLISH: 'x' })).toEqual({ maxDraft: 2500, maxPublish: 100 })
    expect(isShownInCatalog(cat('A', { price_cents: null }))).toBe(false)
  })
})

// ── The route, against fakes ─────────────────────────────────────────────────

const st = vi.hoisted(() => ({
  products: [] as Record<string, unknown>[],
  woo: [] as { id: number; sku: string; status: string; price: string }[],
  runs: [] as Record<string, unknown>[],
  audit: [] as Record<string, unknown>[],
  sets: [] as { id: number; status: string }[],
}))
vi.mock('../lib/woo', () => ({
  isWooConfigured: () => true,
  listWooProductStatuses: async () => st.woo,
  setWooProductStatuses: async (u: { id: number; status: string }[]) => { st.sets.push(...u); return new Map(u.map((x) => [x.id, { status: x.status }])) },
}))
vi.mock('../lib/supabase', () => ({
  getAdminClient: () => ({
    from: (t: string) => {
      const b: Record<string, unknown> = {
        select: () => b, order: () => b, limit: () => b,
        maybeSingle: async () => ({ data: st.runs.at(-1) ?? null, error: null }),
        range: async (from: number, to: number) => ({ data: st.products.slice(from, to + 1), error: null }),
        insert: async (rows: Record<string, unknown> | Record<string, unknown>[]) => { (t === 'audit_log' ? st.audit : st.runs).push(...([] as Record<string, unknown>[]).concat(rows)); return { error: null } },
      }
      return b
    },
  }),
}))

vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => ({ email: 'owner@example.com' }) }))

const { GET } = await import('../app/api/cron/woo-visibility/route')
const { POST: applyAnyway } = await import('../app/admin/api/woo-visibility/route')
const { runCaps, isWooVisibilityDue, maybeRunWooVisibility } = await import('../lib/woo-visibility-run')
const { getAdminClient } = await import('../lib/supabase')
const call = (q = '', auth = 'Bearer s3cret') => GET(new NextRequest(`http://x/api/cron/woo-visibility${q}`, { headers: { authorization: auth } }))

beforeEach(() => {
  process.env.CRON_SECRET = 's3cret'
  delete process.env.WOO_VISIBILITY_MODE
  st.products = [{ id: 'p1', sku: 'A', is_active: true, manually_hidden: true, price_cents: 500 }, { id: 'p2', sku: 'B', is_active: true, manually_hidden: false, price_cents: 500 }]
  st.woo = [{ id: 1, sku: 'A', status: 'publish', price: '5.00' }, { id: 2, sku: 'B', status: 'draft', price: '5.00' }]
  st.runs = []; st.audit = []; st.sets = []
})

describe('GET /api/cron/woo-visibility', () => {
  it('rejects without the CRON_SECRET bearer', async () => {
    expect((await call('', 'Bearer nope')).status).toBe(401)
  })

  it('is a dry run unless WOO_VISIBILITY_MODE=apply, and records the run', async () => {
    const res = await call()
    const body = await res.json()
    expect(body).toMatchObject({ ok: true, mode: 'dry', to_draft: 1, to_publish: 1 })
    expect(st.sets).toEqual([])
    expect(st.runs[0]).toMatchObject({ mode: 'dry', status: 'ok', to_draft: 1, to_publish: 1 })
  })

  it('applies in apply mode: audit rows first, then the status writes', async () => {
    process.env.WOO_VISIBILITY_MODE = 'apply'
    const body = await (await call()).json()
    expect(body).toMatchObject({ ok: true, mode: 'apply', drafted: 1, published: 1 })
    expect(st.audit.map((a) => a.action)).toEqual(['woo_product_drafted', 'woo_product_published'])
    expect(st.sets).toEqual([{ id: 1, status: 'draft' }, { id: 2, status: 'publish' }])
    expect(st.runs[0]).toMatchObject({ mode: 'apply', status: 'ok', drafted: 1, published: 1 })
  })

  it('?dry=1 forces a dry run even in apply mode', async () => {
    process.env.WOO_VISIBILITY_MODE = 'apply'
    expect((await (await call('?dry=1')).json()).mode).toBe('dry')
    expect(st.sets).toEqual([])
  })

  it('refuses over the cap and writes nothing', async () => {
    process.env.WOO_VISIBILITY_MODE = 'apply'
    process.env.WOO_VISIBILITY_MAX_DRAFT = '0'
    const res = await call()
    expect(res.status).toBe(409)
    expect(st.sets).toEqual([])
    expect(st.runs[0]).toMatchObject({ status: 'refused' })
    delete process.env.WOO_VISIBILITY_MAX_DRAFT
  })

  it('an empty catalog read is an error, never "hide everything"', async () => {
    process.env.WOO_VISIBILITY_MODE = 'apply'
    st.products = []
    const res = await call()
    expect(res.status).toBe(500)
    expect(st.sets).toEqual([])
  })
})

describe('runCaps', () => {
  it('raises the env caps to an explicit allowance, never lowers them', () => {
    expect(runCaps({}, { publish: 200, draft: 0 })).toEqual({ maxDraft: 150, maxPublish: 200 })
    expect(runCaps({ WOO_VISIBILITY_MAX_PUBLISH: '300' }, { publish: 200 })).toEqual({ maxDraft: 150, maxPublish: 300 })
    expect(runCaps({}, { publish: -5, draft: 1.5 })).toEqual({ maxDraft: 150, maxPublish: 100 })
  })
})

describe('isWooVisibilityDue', () => {
  const now = new Date('2026-12-03T12:00:00Z')
  it('is due with no run, or when the last one started 55+ minutes ago', () => {
    expect(isWooVisibilityDue(null, now)).toBe(true)
    expect(isWooVisibilityDue('2026-12-03T11:05:00Z', now)).toBe(true)
    expect(isWooVisibilityDue('2026-12-03T11:30:00Z', now)).toBe(false)
  })
})

describe('maybeRunWooVisibility (the Web Connector hourly)', () => {
  it('runs when due and records a run, then skips until an hour has passed', async () => {
    const db = getAdminClient() as never
    expect(await maybeRunWooVisibility(db)).toBe(true)
    expect(st.runs).toHaveLength(1)
    expect(await maybeRunWooVisibility(db)).toBe(false)
    expect(st.runs).toHaveLength(1)
  })

  it('is off with WOO_VISIBILITY_QBWC=off', async () => {
    process.env.WOO_VISIBILITY_QBWC = 'off'
    expect(await maybeRunWooVisibility(getAdminClient() as never)).toBe(false)
    expect(st.runs).toEqual([])
    delete process.env.WOO_VISIBILITY_QBWC
  })
})

describe('POST /admin/api/woo-visibility (Apply anyway)', () => {
  const post = (body: unknown) => applyAnyway(new NextRequest('http://x/admin/api/woo-visibility', { method: 'POST', body: JSON.stringify(body) }))

  it('applies a refused plan when the admin allows those counts', async () => {
    process.env.WOO_VISIBILITY_MODE = 'apply'
    process.env.WOO_VISIBILITY_MAX_PUBLISH = '0'
    const body = await (await post({ publish: 1, draft: 1 })).json()
    expect(body).toMatchObject({ ok: true, published: 1, drafted: 1 })
    expect(st.audit[0]).toMatchObject({ performed_by: 'owner@example.com (apply anyway)' })
    delete process.env.WOO_VISIBILITY_MAX_PUBLISH
  })

  it('still refuses a plan bigger than what was allowed', async () => {
    process.env.WOO_VISIBILITY_MODE = 'apply'
    process.env.WOO_VISIBILITY_MAX_PUBLISH = '0'
    st.products.push({ id: 'p3', sku: 'C', is_active: true, manually_hidden: false, price_cents: 500 })
    st.woo.push({ id: 3, sku: 'C', status: 'draft', price: '5.00' })
    const res = await post({ publish: 1, draft: 1 })
    expect(res.status).toBe(409)
    expect(st.sets).toEqual([])
    delete process.env.WOO_VISIBILITY_MAX_PUBLISH
  })

  it('rejects a body without whole-number counts', async () => {
    expect((await post({ publish: 'lots' })).status).toBe(400)
  })
})
