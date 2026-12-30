import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { DUP_DISMISS, DUP_REOPEN, FLAGGED_DUPLICATES, dismissedGroups, dupKey, findDuplicateGroups, groupId, isGroupId, withFlaggedGroups } from '../lib/duplicates'

// "Possible duplicates" (/admin/duplicates): same name under different SKUs.

describe('dupKey', () => {
  it('ignores pack spec, case, punctuation and plural -s', () => {
    expect(dupKey('3D Printed Lobster - 12/pk 16bx/cs cs.192')).toBe(dupKey('3D printed lobsters - 6/pk 8bx/cs cs.48'))
    expect(dupKey('3 in 1 Wooden Flower Basket')).toBe(dupKey('3 in 1 wooden flower baskets'))
    expect(dupKey('Glass')).toBe('glass')
  })

  it('keeps sizes and different words apart', () => {
    expect(dupKey('Chinese Dragon 12"')).not.toBe(dupKey('Chinese Dragon 18"'))
    expect(dupKey('Gold Flower Dome')).not.toBe(dupKey('Wood Flower Dome'))
  })
})

describe('findDuplicateGroups', () => {
  const p = (id: string, sku: string, name: string) => ({ id, sku, name })
  it('groups of 2+, biggest first, SKUs sorted, stable id', () => {
    const g = findDuplicateGroups([
      p('p3', 'D751121', 'Hammerhead Sharks - 12/pk 16bx/cs'),
      p('p1', '3D801229', 'Hammerhead Shark - 12/pk 16bx/cs'),
      p('p5', 'F2', 'Crochet Flower'), p('p6', 'F1', 'Crochet Flower'), p('p7', 'F3', 'crochet flower'),
      p('p9', 'X1', 'Only One'),
      p('p8', 'Y1', 'a'), p('p0', 'Y2', 'a'),
    ])
    expect(g.map((x) => [x.key, x.products.map((y) => y.sku)])).toEqual([
      ['crochet flower', ['F1', 'F2', 'F3']],
      ['hammerhead shark', ['3D801229', 'D751121']],
    ])
    expect(g[1].id).toBe('p1+p3')
  })
})

describe('withFlaggedGroups', () => {
  const p = (id: string, sku: string, name: string) => ({ id, sku, name })
  const flagged = [
    { skus: ['A1-PUR', 'A1-Purp'], reason: 'same photo' },
    { skus: ['B1', 'B2'], reason: 'captioned B1' },
    { skus: ['C1', 'C2'], reason: 'one is hidden' },
  ]
  it('adds pairs the name match misses, explains ones it found, skips ones not both on the site', () => {
    const products = [
      p('p1', 'A1-PUR', 'Lilac Paper'), p('p2', 'A1-Purp', 'Purple Paper'),
      p('p3', 'B1', 'Dragon'), p('p4', 'B2', 'Dragon'),
      p('p5', 'C1', 'Cup'),
    ]
    const g = withFlaggedGroups(findDuplicateGroups(products), products, flagged)
    expect(g.map((x) => [x.id, x.products.map((y) => y.sku), x.reason])).toEqual([
      ['p3+p4', ['B1', 'B2'], 'captioned B1'],
      ['p1+p2', ['A1-PUR', 'A1-Purp'], 'same photo'],
    ])
  })

  it('the real list has pairs of distinct SKUs', () => {
    for (const f of FLAGGED_DUPLICATES) expect(new Set(f.skus.map((s) => s.toUpperCase())).size).toBeGreaterThan(1)
  })
})

describe('decisions', () => {
  it('latest of dismiss/reopen wins; a changed group is a new id', () => {
    const rows = [
      { entity_id: 'a+b', action: DUP_DISMISS, created_at: '2026-12-01' },
      { entity_id: 'a+b', action: DUP_REOPEN, created_at: '2026-12-02' },
      { entity_id: 'c+d', action: DUP_DISMISS, created_at: '2026-12-03' },
      { entity_id: 'e+f', action: 'something_else', created_at: '2026-12-04' },
    ]
    expect([...dismissedGroups(rows)]).toEqual(['c+d'])
    expect(groupId(['d', 'c', 'x'])).toBe('c+d+x')
  })

  it('isGroupId accepts product ids joined by +, nothing else', () => {
    expect(isGroupId('prod-00001+prod-00002')).toBe(true)
    expect(isGroupId('prod-00001')).toBe(false)
    expect(isGroupId('a+b),or(x')).toBe(false)
    expect(isGroupId(5)).toBe(false)
  })
})

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({ products: [] as Row[], audits: [] as Row[] }))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => ({ email: 'boss@x.com' }) }))
vi.mock('../lib/supabase', () => ({
  getAdminClient: () => ({
    from: (t: string) => ({
      select: () => ({ in: async (_k: string, ids: string[]) => ({ data: st.products.filter((p) => ids.includes(p.id as string)), error: null }) }),
      insert: async (r: Row) => { if (t === 'audit_log') st.audits.push(r); return { error: null } },
    }),
  }),
}))

describe('POST /admin/api/duplicates', () => {
  const post = async (body: unknown) => {
    const { POST } = await import('../app/admin/api/duplicates/route')
    const res = await POST(new NextRequest('http://x/admin/api/duplicates', { method: 'POST', body: JSON.stringify(body) }))
    return res.status
  }
  beforeEach(() => {
    st.products = [{ id: 'p1', sku: 'B' }, { id: 'p2', sku: 'A' }]
    st.audits = []
  })

  it('records "not duplicates" as an audit row with the SKUs', async () => {
    expect(await post({ group: 'p1+p2', action: 'dismiss' })).toBe(200)
    expect(st.audits[0]).toMatchObject({ action: DUP_DISMISS, entity_type: 'product_group', entity_id: 'p1+p2', entity_label: 'A, B', performed_by: 'boss@x.com' })
    expect(await post({ group: 'p1+p2', action: 'reopen' })).toBe(200)
    expect(st.audits[1].action).toBe(DUP_REOPEN)
  })

  it('refuses bad input and unknown products', async () => {
    expect(await post({ group: 'p1', action: 'dismiss' })).toBe(400)
    expect(await post({ group: 'p1+p2', action: 'delete' })).toBe(400)
    expect(await post({ group: 'p1+p9', action: 'dismiss' })).toBe(404)
    expect(st.audits).toEqual([])
  })
})
