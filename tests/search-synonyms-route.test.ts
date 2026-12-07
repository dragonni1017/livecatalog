import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// /admin/api/search-synonyms with a fake DB: validation, what gets written,
// duplicate terms, audit + cache clear on every change.

const state = vi.hoisted(() => ({
  rows: [] as { id: string; term: string; expands_to: string[]; note: string | null }[],
  writes: [] as { op: string; payload?: unknown }[],
  insertError: null as { code: string; message: string } | null,
  audits: [] as { action: string }[],
  cleared: 0,
}))
vi.mock('../lib/auth-server', () => ({ getActorEmail: async () => 'boss@example.com' }))
vi.mock('../lib/audit', () => ({ logAudit: async (a: { action: string }) => { state.audits.push(a) } }))
vi.mock('../lib/search-vocab', () => ({ loadSearchVocabulary: async () => new Map([['balloons', 30], ['balloon', 3]]) }))
vi.mock('../lib/search-synonyms', () => ({
  clearSearchSynonymCache: () => { state.cleared++ },
  listSearchSynonyms: async () => state.rows,
}))
function query() {
  let op = 'select', payload: unknown, id: string | null = null
  const q: Record<string, unknown> = {}
  q.select = () => q
  q.eq = (_k: string, v: string) => { id = v; return q }
  q.insert = (p: unknown) => { op = 'insert'; payload = p; return q }
  q.update = (p: unknown) => { op = 'update'; payload = p; return q }
  q.delete = () => { op = 'delete'; return q }
  const result = () => {
    if (op === 'select') return { data: state.rows.find((r) => r.id === id) ?? null, error: null }
    state.writes.push({ op, payload })
    if (op === 'insert') return state.insertError ? { data: null, error: state.insertError } : { data: { id: 'new', ...(payload as object) }, error: null }
    if (op === 'update') return { data: { ...state.rows.find((r) => r.id === id), ...(payload as object) }, error: null }
    return { data: null, error: null }
  }
  q.single = async () => result()
  q.maybeSingle = async () => result()
  q.then = (res: (v: unknown) => void) => res(result())
  return q
}
vi.mock('../lib/supabase', () => ({ getAdminClient: () => ({ from: () => query() }) }))

import { DELETE, GET, PATCH, POST } from '../app/admin/api/search-synonyms/route'
const req = (method: string, body?: unknown, qs = '') =>
  new NextRequest(`http://x/admin/api/search-synonyms${qs}`, { method, body: body ? JSON.stringify(body) : undefined })

beforeEach(() => {
  state.rows = [{ id: 's1', term: 'capybara', expands_to: ['bear'], note: null }]
  state.writes = []
  state.insertError = null
  state.audits = []
  state.cleared = 0
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('/admin/api/search-synonyms', () => {
  it('adds a cleaned synonym, audit-logs it and clears the cache', async () => {
    const res = await POST(req('POST', { term: ' Balloon ', expandsTo: 'balloons, Latex', note: 'from searches' }))
    expect(res.status).toBe(201)
    expect(state.writes[0]).toMatchObject({ op: 'insert', payload: { term: 'balloon', expands_to: ['balloons', 'latex'], note: 'from searches', created_by: 'boss@example.com' } })
    expect(state.audits.map((a) => a.action)).toEqual(['search_synonym_added'])
    expect(state.cleared).toBe(1)
  })

  it('refuses bad input without writing', async () => {
    for (const body of [{ term: 'two words', expandsTo: 'x' }, { term: 'ok', expandsTo: '' }, { term: 'ok', expandsTo: 'bad,(word)' }]) {
      expect((await POST(req('POST', body))).status).toBe(400)
    }
    expect(state.writes).toEqual([])
    expect(state.cleared).toBe(0)
  })

  it('a term that already exists is a 409, not an overwrite', async () => {
    state.insertError = { code: '23505', message: 'duplicate key' }
    const res = await POST(req('POST', { term: 'capybara', expandsTo: 'plush' }))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/already has a synonym/)
    expect(state.audits).toEqual([])
  })

  it('edits what a term finds (the term itself never changes)', async () => {
    const res = await PATCH(req('PATCH', { id: 's1', term: 'hacked', expandsTo: ['bear', 'plush'] }))
    expect(res.status).toBe(200)
    expect(state.writes[0].payload).toMatchObject({ expands_to: ['bear', 'plush'] })
    expect(state.writes[0].payload).not.toHaveProperty('term')
    expect(state.audits.map((a) => a.action)).toEqual(['search_synonym_changed'])
    expect((await PATCH(req('PATCH', { id: 'nope', expandsTo: 'x' }))).status).toBe(404)
  })

  it('removes one, audit-logged', async () => {
    expect((await DELETE(req('DELETE', undefined, '?id=s1'))).status).toBe(200)
    expect(state.writes).toEqual([{ op: 'delete', payload: undefined }])
    expect(state.audits.map((a) => a.action)).toEqual(['search_synonym_removed'])
    expect((await DELETE(req('DELETE', undefined, '?id=missing'))).status).toBe(404)
  })

  it('lists synonyms and suggests catalog words', async () => {
    expect((await (await GET(req('GET'))).json()).synonyms).toHaveLength(1)
    expect((await (await GET(req('GET', undefined, '?suggest=baloon'))).json()).candidates).toEqual(['balloon', 'balloons'])
  })
})
