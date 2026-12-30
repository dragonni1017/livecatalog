import { beforeEach, describe, expect, it, vi } from 'vitest'

// lib/photo-release.ts (migration 0104): a product hidden only for want of a
// photo goes on the storefront once it has a photo and a price, and nothing
// else does. Fake products table whose filters really apply; `missingColumn`
// answers like PostgREST before the migration, `raceIds` makes the guarded
// UPDATE find nothing (the row changed between the read and the write).

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({ rows: [] as Row[], audits: [] as Row[], missingColumn: false, raceIds: new Set<string>(), badPhotos: new Map<string, string>() }))
vi.mock('../lib/audit', () => ({ logAudit: async (a: Row) => { st.audits.push(a) } }))
// The photo check (lib/photo-check.ts, tested in photo-check.test.ts): ids in st.badPhotos fail it.
vi.mock('../lib/photo-check', () => ({
  photoBlocks: async (_db: unknown, ps: { id: string }[]) => new Map(ps.filter((p) => st.badPhotos.has(p.id)).map((p) => [p.id, st.badPhotos.get(p.id)!])),
}))

function from() {
  const filters: ((r: Row) => boolean)[] = []
  let patch: Row | null = null
  const run = () => {
    if (st.missingColumn) return { data: null, error: { code: '42703', message: 'column products.awaiting_photo does not exist' } }
    let hit = st.rows.filter((r) => filters.every((f) => f(r)))
    if (patch) {
      hit = hit.filter((r) => !st.raceIds.has(r.id as string))
      hit.forEach((r) => Object.assign(r, patch))
    }
    return { data: hit.map((r) => ({ ...r })), error: null }
  }
  const b: Record<string, unknown> = {
    select: () => b,
    order: () => b,
    range: () => b,
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b },
    in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return b },
    gt: (c: string, v: number) => { filters.push((r) => Number(r[c] ?? 0) > v); return b },
    not: (c: string, _op: string, v: unknown) => { filters.push((r) => r[c] !== v); return b },
    update: (p: Row) => { patch = p; return b },
    then: (res: (v: unknown) => void) => res(run()),
  }
  return b
}
const db = { from }
const { releasePhotoHolds, isMissingAwaitingPhoto } = await import('../lib/photo-release')

const P = (id: string, over: Row = {}): Row => ({
  id, sku: id.toUpperCase(), name: `Product ${id}`, image_url: `https://res.cloudinary.com/demo/image/upload/v1/${id}.jpg`,
  manually_hidden: true, awaiting_photo: true, awaiting_price: false, is_active: true, price_cents: 500, ...over,
})

beforeEach(() => {
  st.audits = []
  st.missingColumn = false
  st.raceIds = new Set()
  st.badPhotos = new Map()
  st.rows = [
    P('a'),                                    // ready: shown
    P('b', { image_url: null }),               // still no photo
    P('c', { image_url: '   ' }),              // blank photo
    P('d', { price_cents: 0 }),                // $0: never shown
    P('e', { awaiting_price: true }),          // also waiting for a price
    P('f', { awaiting_photo: false }),         // hidden by hand
    P('g', { is_active: false }),              // inactive
    P('h', { manually_hidden: false }),        // already visible
  ]
})

describe('releasePhotoHolds', () => {
  it('daily catch-up shows only products waiting just for a photo that now have one and a price', async () => {
    const r = await releasePhotoHolds(db, { actor: 'cron' })
    expect(r.shown.map((s) => s.sku)).toEqual(['A'])
    expect(st.rows.find((x) => x.id === 'a')).toMatchObject({ manually_hidden: false, awaiting_photo: false })
    for (const id of ['b', 'c', 'd', 'e', 'f', 'g']) expect(st.rows.find((x) => x.id === id)?.manually_hidden).toBe(true)
    expect(st.audits).toEqual([expect.objectContaining({ action: 'product_unhidden', entity_id: 'a', entity_label: 'A', performed_by: 'cron', new_value: 'on storefront [photo added]' })])
  })

  it('with ids, only looks at those products', async () => {
    st.rows.push(P('z'))
    const r = await releasePhotoHolds(db, { ids: ['z', 'f'], actor: 'admin' })
    expect(r.shown.map((s) => s.sku)).toEqual(['Z'])
    expect(st.rows.find((x) => x.id === 'a')?.manually_hidden).toBe(true)
    expect(await releasePhotoHolds(db, { ids: [], actor: 'admin' })).toEqual({ shown: [], held: [] })
  })

  it('skips a product that changed between the check and the update', async () => {
    st.raceIds = new Set(['a'])
    const r = await releasePhotoHolds(db, { actor: 'cron' })
    expect(r.shown).toEqual([])
    expect(st.audits).toEqual([])
  })

  it('before migration 0104: does nothing and says so', async () => {
    st.missingColumn = true
    expect(await releasePhotoHolds(db, { actor: 'cron' })).toEqual({ shown: [], held: [], unavailable: true })
    expect(isMissingAwaitingPhoto({ code: 'PGRST204', message: "Could not find the 'awaiting_photo' column of 'products'" })).toBe(true)
    expect(isMissingAwaitingPhoto({ code: '42703', message: 'column x does not exist' })).toBe(false)
  })
})

describe('releasePhotoHolds: the photo check', () => {
  it('a product whose photo fails the check stays hidden and is listed with the reason', async () => {
    st.rows.push(P('y'))
    st.badPhotos.set('y', 'Tiny (120x90): too small to show.')
    const r = await releasePhotoHolds(db, { actor: 'cron' })
    expect(r.shown.map((s) => s.sku)).toEqual(['A'])
    expect(r.held).toEqual([{ id: 'y', sku: 'Y', name: 'Product y', reason: 'Tiny (120x90): too small to show.' }])
    expect(st.rows.find((x) => x.id === 'y')).toMatchObject({ manually_hidden: true, awaiting_photo: true })
    expect(st.audits.map((a) => a.entity_id)).toEqual(['a'])
  })
})
