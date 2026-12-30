import { describe, expect, it, vi } from 'vitest'
import { refreshNameReviewRow } from '@/lib/name-review'

// Pending /admin/name-review rows whose product was renamed after they were
// queued (lib/name-review-refresh.ts, nightly in /api/sync).

type Row = Record<string, unknown>
const audits: Row[] = []
vi.mock('../lib/audit', () => ({ logAudit: async (a: Row) => { audits.push(a) } }))

describe('refreshNameReviewRow', () => {
  const row = (current_name: string, suggested_name: string | null = null) => ({ current_name, suggested_name })

  it('leaves a current row, or one whose product is gone, alone', () => {
    expect(refreshNameReviewRow(row('Cow - 1/pk 2bx/cs cs.2'), 'Cow - 1/pk 2bx/cs cs.2')).toBeNull()
    expect(refreshNameReviewRow(row('Cow'), undefined)).toBeNull()
  })

  it('only the pack-size ending added: takes the live name, adds the ending to the suggestion', () => {
    expect(refreshNameReviewRow(row('Handheld Ice Pack Folding Mall Fan', 'Handheld Ice Pack Folding Small Fan'), 'Handheld Ice Pack Folding Mall Fan - 1/pk 60bx/cs cs.60'))
      .toEqual({ kind: 'ending', current_name: 'Handheld Ice Pack Folding Mall Fan - 1/pk 60bx/cs cs.60', suggested_name: 'Handheld Ice Pack Folding Small Fan - 1/pk 60bx/cs cs.60' })
    // No suggestion stays none; a suggestion that already has an ending is kept.
    expect(refreshNameReviewRow(row('S 3D Dino Toy'), 'S 3D Dino Toy - 1/pk 72bx/cs cs.72')).toMatchObject({ kind: 'ending', suggested_name: null })
    expect(refreshNameReviewRow(row('Cow', 'Ox - 1/pk 2bx/cs cs.2'), 'Cow - 1/pk 2bx/cs cs.2')).toMatchObject({ suggested_name: 'Ox - 1/pk 2bx/cs cs.2' })
  })

  it('renamed any other way (already approved elsewhere, a different word): skip', () => {
    expect(refreshNameReviewRow(row('Lavedar Paper - 20/pk 60bx/cs cs.60', 'Lavender Paper - 20/pk 60bx/cs cs.60'), 'Lavender Paper - 20/pk 60bx/cs cs.60')).toEqual({ kind: 'renamed' })
    expect(refreshNameReviewRow(row('Slime'), 'Bear Bottle Slime - 1/pk 48bx/cs cs.48')).toEqual({ kind: 'renamed' })
    // A pack-size change is a rename, not just an added ending.
    expect(refreshNameReviewRow(row('Cow - 1/pk 2bx/cs cs.2'), 'Cow - 1/pk 4bx/cs cs.4')).toEqual({ kind: 'renamed' })
  })
})

describe('refreshNameReview', () => {
  function fakeDb(items: Row[], products: Row[]) {
    const from = (table: string) => {
      const f: ((r: Row) => boolean)[] = []
      let patch: Row | null = null
      let after = false
      const rows = () => (table === 'products' ? products : items)
      const b: Row = {
        select: () => b, order: () => b,
        range: (a: number) => { after = a > 0; return b },
        in: (c: string, v: unknown[]) => { f.push((r) => v.includes(r[c])); return b },
        eq: (c: string, v: unknown) => { f.push((r) => r[c] === v); return b },
        update: (p: Row) => { patch = p; return b },
        then: (res: (v: unknown) => void) => {
          const hit = after ? [] : rows().filter((r) => f.every((x) => x(r)))
          if (patch) hit.forEach((r) => Object.assign(r, patch))
          res({ data: hit.map((r) => ({ ...r })), error: null })
        },
      }
      return b
    }
    return { from }
  }

  it('updates ending-only rows, skips renamed ones, leaves current ones; audits each', async () => {
    const { refreshNameReview } = await import('@/lib/name-review-refresh')
    const items: Row[] = [
      { id: 'a', batch: 'b1', product_id: 'p1', sku: 'A1', status: 'pending', current_name: 'Mall Fan', suggested_name: 'Small Fan' },
      { id: 'b', batch: 'b1', product_id: 'p2', sku: 'B1', status: 'pending', current_name: 'Lavedar', suggested_name: 'Lavender' },
      { id: 'c', batch: 'b1', product_id: 'p3', sku: 'C1', status: 'pending', current_name: 'Fine - 1/pk 2bx/cs cs.2', suggested_name: null },
      { id: 'd', batch: 'b1', product_id: 'p4', sku: 'D1', status: 'skipped', current_name: 'Old', suggested_name: null },
    ]
    const products: Row[] = [
      { id: 'p1', name: 'Mall Fan - 1/pk 60bx/cs cs.60' },
      { id: 'p2', name: 'Lavender' },
      { id: 'p3', name: 'Fine - 1/pk 2bx/cs cs.2' },
      { id: 'p4', name: 'New' },
    ]
    audits.length = 0
    const r = await refreshNameReview(fakeDb(items, products))
    expect(r).toEqual({ updated: ['A1'], skipped: ['B1'] })
    expect(items[0]).toMatchObject({ status: 'pending', current_name: 'Mall Fan - 1/pk 60bx/cs cs.60', suggested_name: 'Small Fan - 1/pk 60bx/cs cs.60' })
    expect(items[1]).toMatchObject({ status: 'skipped', result: expect.stringContaining('"Lavender"') })
    expect(items[2]).toMatchObject({ status: 'pending', current_name: 'Fine - 1/pk 2bx/cs cs.2' })
    expect(items[3]).toMatchObject({ status: 'skipped', current_name: 'Old' })
    expect(audits.map((a) => a.action)).toEqual(['name_review_updated', 'name_review_skipped'])
  })
})
