import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// POST /admin/api/bins/assign: preview writes nothing; apply saves the pick
// bins per destination bin, audits old -> new, and reads them back.

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({
  products: [] as Row[],
  bins: [] as Row[],
  audits: [] as Row[],
  updates: 0,
  noColumn: false,
}))

vi.mock('../lib/audit', () => ({ logAudit: async (e: Row) => { st.audits.push(e) } }))
vi.mock('../lib/supabase', () => {
  const from = (table: string) => {
    const rows = () => (table === 'products' ? st.products : table === 'bins' ? st.bins : [])
    let ids: unknown[] | null = null
    let patch: Row | null = null
    let cols = ''
    const b: Record<string, unknown> = {
      select: (c?: string) => { cols = c ?? ''; return b },
      order: () => b,
      limit: () => b,
      range: () => b,
      in: (_k: string, v: unknown[]) => { ids = v; return b },
      update: (p: Row) => { patch = p; return b },
      then: (res: (v: unknown) => void) => {
        if (table === 'products' && st.noColumn && cols.includes('pick_bin_id')) return res({ data: null, error: { message: 'column products.pick_bin_id does not exist' } })
        let hit = rows().filter((r) => !ids || ids.includes(r.id))
        if (patch) {
          st.updates++
          hit.forEach((r) => Object.assign(r, patch))
        }
        hit = hit.map((r) => ({ ...r }))
        res({ data: hit, error: null })
      },
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})

const { POST } = await import('../app/admin/api/bins/assign/route')
const post = (body: Row) => POST(new NextRequest('http://x/admin/api/bins/assign', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  st.products = [
    { id: 'p1', sku: 'F1', name: 'Bow', pick_bin_id: null },
    { id: 'p2', sku: 'F2', name: 'Box', pick_bin_id: 'b1' },
    { id: 'p3', sku: 'F3', name: 'Tag', pick_bin_id: null },
  ]
  st.bins = [{ id: 'b1', code: '1314-08-1', status: 'ACTIVE' }, { id: 'b2', code: '0708-09-1', status: 'ACTIVE' }]
  st.audits = []
  st.updates = 0
  st.noColumn = false
})

const ROWS = [{ sku: 'F1', bin: '1314-08-1' }, { sku: 'F2', bin: '708-9-1' }, { sku: 'F3', bin: '1314-08-1' }, { sku: 'NOPE', bin: '1314-08-1' }]

describe('POST /admin/api/bins/assign', () => {
  it('preview: the plan, nothing written', async () => {
    const res = await post({ rows: ROWS })
    const { plan } = await res.json()
    expect(plan.changes.map((c: Row) => `${c.sku}:${c.from}->${c.to}`)).toEqual(['F1:null->1314-08-1', 'F2:1314-08-1->0708-09-1', 'F3:null->1314-08-1'])
    expect(plan.unknownSkus).toEqual(['NOPE'])
    expect(st.updates).toBe(0)
    expect(st.audits).toEqual([])
  })

  it('apply: one update per destination bin, audited old -> new, read back', async () => {
    const res = await post({ rows: ROWS, apply: true })
    expect(await res.json()).toMatchObject({ applied: 3, verified: 3 })
    expect(st.updates).toBe(2) // b1 (F1, F3) and b2 (F2)
    expect(st.products.map((p) => p.pick_bin_id)).toEqual(['b1', 'b2', 'b1'])
    expect(st.audits).toHaveLength(1)
    expect(st.audits[0]).toMatchObject({ action: 'pick_bins_assigned', entity_type: 'products' })
    expect(JSON.parse(String(st.audits[0].old_value))).toEqual([{ sku: 'F1', bin: null }, { sku: 'F2', bin: '1314-08-1' }, { sku: 'F3', bin: null }])
  })

  it('applying again changes nothing', async () => {
    await post({ rows: ROWS, apply: true })
    st.updates = 0
    const again = await (await post({ rows: ROWS, apply: true })).json()
    expect(again).toMatchObject({ applied: 0 })
    expect(again.plan.unchanged).toBe(3)
    expect(st.updates).toBe(0)
  })

  it('before migration 0118: says to run it', async () => {
    st.noColumn = true
    const res = await post({ rows: ROWS })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('migration 0118')
  })

  it('needs rows', async () => {
    expect((await post({ rows: [] })).status).toBe(400)
  })
})
