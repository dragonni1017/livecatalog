import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// Reps say which QuickBooks Rep code is theirs (migration 0109): who gets
// asked about which code, the rep's yes / no / take back, and the office's
// approve / decline on /admin/customer-reps. Invented names only (public repo).
//
// A small in-memory Supabase: filters really apply and writes really change
// the tables, so a whole answer -> approve flow can be followed.

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({
  user: null as { id: string; email: string; app_metadata: { role: string } } | null,
  tables: {} as Record<string, Row[]>,
  missing: [] as string[],
  repUsers: [] as { id: string; email: string; app_metadata: { role: string } }[],
  audits: [] as Record<string, unknown>[],
}))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => st.user, getActorEmail: async () => 'boss@example.com' }))
vi.mock('../lib/rate-limit', () => ({ createRateLimiter: () => ({ hit: async () => true }) }))
vi.mock('../lib/audit', () => ({ logAudit: async (a: Record<string, unknown>) => { st.audits.push(a) } }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))

const PK: Record<string, string[]> = { rep_code_answers: ['code', 'rep_email'], qb_rep_map: ['initials'] }
function query(table: string) {
  const filters: ((r: Row) => boolean)[] = []
  let op: 'select' | 'upsert' | 'update' | 'delete' = 'select'
  let payload: Row | Row[] | null = null
  let returning = false
  const run = () => {
    if (st.missing.includes(table)) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` } }
    const rows = (st.tables[table] ??= [])
    const hit = (r: Row) => filters.every((f) => f(r))
    if (op === 'select') return { data: rows.filter(hit), error: null }
    if (op === 'upsert') {
      for (const p of Array.isArray(payload) ? payload : [payload!]) {
        const key = PK[table] ?? ['id']
        const i = rows.findIndex((r) => key.every((k) => r[k] === p[k]))
        if (i >= 0) rows[i] = { ...rows[i], ...p }
        else rows.push({ ...p })
      }
      return { data: null, error: null }
    }
    const matched = rows.filter(hit)
    if (op === 'update') for (const r of matched) Object.assign(r, payload)
    if (op === 'delete') st.tables[table] = rows.filter((r) => !hit(r))
    return { data: returning ? matched : null, error: null }
  }
  const q: Record<string, unknown> = {}
  q.select = () => { if (op !== 'select') returning = true; return q }
  q.order = () => q
  q.limit = () => q
  q.range = () => q
  q.eq = (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q }
  q.neq = (k: string, v: unknown) => { filters.push((r) => r[k] !== v); return q }
  q.is = (k: string) => { filters.push((r) => r[k] == null); return q }
  q.in = (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return q }
  q.upsert = (p: Row | Row[]) => { op = 'upsert'; payload = p; return q }
  q.update = (p: Row) => { op = 'update'; payload = p; return q }
  q.delete = () => { op = 'delete'; return q }
  q.maybeSingle = async () => { const r = run(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error } }
  q.then = (res: (v: unknown) => void, rej?: (e: unknown) => void) => { try { res(run()) } catch (e) { rej?.(e) } }
  return q
}
const fakeDb = { from: (t: string) => query(t), auth: { admin: { listUsers: async () => ({ data: { users: st.repUsers }, error: null }) } } }
vi.mock('../lib/supabase', () => ({ getAdminClient: () => fakeDb }))

import { answersForAdmin, codeSummaries, repCodeQuestions, type CodeSummary, type RepCodeAnswer } from '../lib/rep-code-questions'
import { POST as repPost } from '../app/rep/api/code-answers/route'
import { POST as adminPost } from '../app/admin/api/customer-reps/route'
import RepCodeQuestions from '../components/rep/RepCodeQuestions'

const ANA = 'anabeth@example.com'
const THEO = 'theo@example.com'
const JACQUI = 'jacqui@example.com'
const REPS = [ANA, JACQUI, THEO]
const codes = (...cs: [string, number][]): CodeSummary[] => cs.map(([code, customers]) => ({ code, customers, examples: [] }))
const NAMES = new Map<string, string | null>([
  ['ABC', 'Ana Beth Cruz'],
  ['T', 'Theo Park'],
  ['TLSHO', 'Theo Lin'],
  ['JASHO', 'Jacinta Ortiz'],
  ['LA', 'Lena Alvarez'],
])
const ask = (me: string, o: { mapped?: [string, string][]; answered?: string[]; cs?: CodeSummary[] } = {}) =>
  repCodeQuestions({ me, reps: REPS, codes: o.cs ?? codes(['ABC', 50], ['T', 40], ['TLSHO', 30], ['JASHO', 20], ['LA', 10]), mapped: new Map(o.mapped ?? []), qbNames: NAMES, answered: new Set(o.answered ?? []) })
    .map((q) => `${q.code}:${q.why}`)

describe('who is asked about which code', () => {
  it("asks when QuickBooks' name fits the login, including both of two same-first-name people", () => {
    expect(ask(ANA)).toEqual(['ABC:name'])
    expect(ask(THEO)).toEqual(['T:name', 'TLSHO:name'])
  })
  it('falls back to the letters when the name fits no login, and asks nobody when neither fits', () => {
    // "Jacinta Ortiz" fits no login; JA fits jacqui. "Lena Alvarez" fits nobody at all.
    expect(ask(JACQUI)).toEqual(['JASHO:letters'])
    expect(ask(ANA)).not.toContain('LA:name')
  })
  it('never asks about a code whose name fits someone else', () => {
    expect(ask(THEO)).not.toContain('ABC:letters')
  })
  it('skips mapped codes, show codes whose base is mapped, and answered codes', () => {
    expect(ask(THEO, { mapped: [['T', THEO]] })).toEqual(['TLSHO:name'])
    expect(ask(THEO, { answered: ['T'] })).toEqual(['TLSHO:name'])
    expect(ask(THEO, { cs: codes(['T', 5], ['TSHO', 3]), mapped: [['T', ANA]] })).toEqual([])
  })
  it('never asks by one letter alone (it fits every login starting with it)', () => {
    const q = (code: string, name: string | null) => repCodeQuestions({ me: THEO, reps: REPS, codes: codes([code, 9]), mapped: new Map(), qbNames: new Map([[code, name]]), answered: new Set() }).length
    expect([q('T', null), q('T', 'Yolanda Zee'), q('TSHO', null)]).toEqual([0, 0, 0])
    // A one-letter code whose QuickBooks name fits is still asked.
    expect(q('T', 'Theo Park')).toBe(1)
  })
  it('asks by letters when QuickBooks has no name', () => {
    expect(repCodeQuestions({ me: THEO, reps: REPS, codes: codes(['TO', 4]), mapped: new Map(), qbNames: new Map(), answered: new Set() }).map((q) => q.why)).toEqual(['letters'])
  })
})

describe('codeSummaries / answersForAdmin', () => {
  it('counts customers per code with a few names, biggest first', () => {
    const out = codeSummaries([
      { salesRep: 't', companyName: 'Zed Shop', fullName: 'Zed' },
      { salesRep: 'T', companyName: null, fullName: 'Alpha Mart' },
      { salesRep: 'ABC', companyName: 'Bee Store', fullName: 'Bee' },
      { salesRep: null, companyName: 'No Rep', fullName: 'No Rep' },
    ])
    expect(out).toEqual([
      { code: 'T', customers: 2, examples: ['Alpha Mart', 'Zed Shop'] },
      { code: 'ABC', customers: 1, examples: ['Bee Store'] },
    ])
  })
  it('lists waiting yeses before noes, and leaves out decided answers and mapped codes', () => {
    const a = (code: string, repEmail: string, answer: 'yes' | 'no', decision: RepCodeAnswer['decision'] = null, at = '2026-12-08T10:00:00Z'): RepCodeAnswer => ({ code, repEmail, answer, qbName: null, answeredAt: at, decision })
    const out = answersForAdmin([a('T', ANA, 'no', null, '2026-12-08T09:00:00Z'), a('T', THEO, 'yes'), a('T', JACQUI, 'yes', 'declined'), a('ABC', ANA, 'yes')], new Map([['ABC', ANA]]))
    expect(Object.keys(out)).toEqual(['T'])
    expect(out.T.map((x) => `${x.repEmail}:${x.answer}`)).toEqual([`${THEO}:yes`, `${ANA}:no`])
  })
})

const rep = (email: string) => ({ id: `u-${email}`, email, app_metadata: { role: 'rep' } })
const post = (fn: typeof repPost, path: string, body: unknown) => fn(new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body) }))
const answerAs = async (email: string, body: unknown) => { st.user = rep(email); return post(repPost, '/rep/api/code-answers', body) }
const answers = () => (st.tables.rep_code_answers ?? []).map((r) => `${r.code}:${r.rep_email}:${r.answer}:${r.decision ?? '-'}`).sort()

beforeEach(() => {
  st.user = null
  st.tables = { qb_sales_reps: [{ initial: 'T', name: 'Theo Park' }, { initial: 'TLSHO', name: 'Theo Lin' }], qb_customer_directory: [{ qb_customer_list_id: 'L1', sales_rep: 'XY' }] }
  st.missing = []
  st.repUsers = REPS.map(rep)
  st.audits = []
})

describe('/rep/api/code-answers', () => {
  it('only reps, only yes / no / undo, only codes QuickBooks has', async () => {
    expect((await post(repPost, '/rep/api/code-answers', { code: 'T', answer: 'yes' })).status).toBe(403)
    st.user = { id: 'u-admin', email: 'boss@example.com', app_metadata: { role: 'admin' } }
    expect((await post(repPost, '/rep/api/code-answers', { code: 'T', answer: 'yes' })).status).toBe(403)
    expect((await answerAs(THEO, { code: 'T', answer: 'maybe' })).status).toBe(400)
    expect((await answerAs(THEO, { code: '', answer: 'yes' })).status).toBe(400)
    expect((await answerAs(THEO, { code: 'QQ', answer: 'yes' })).status).toBe(404)
    expect(answers()).toEqual([])
    // A code only customers carry (not on QuickBooks' rep list) still counts.
    expect((await answerAs(THEO, { code: 'xy', answer: 'no' })).status).toBe(200)
    expect(answers()).toEqual([`XY:${THEO}:no:-`])
  })

  it('saves the answer with the QuickBooks name, can change it, and take it back until the office decides', async () => {
    expect((await answerAs(THEO, { code: ' t ', answer: 'no' })).status).toBe(200)
    expect((await answerAs(THEO, { code: 'T', answer: 'yes' })).status).toBe(200)
    expect(st.tables.rep_code_answers).toMatchObject([{ code: 'T', rep_email: THEO, answer: 'yes', qb_name: 'Theo Park', decision: null }])
    expect((await answerAs(THEO, { code: 'T', answer: 'undo' })).status).toBe(200)
    expect(answers()).toEqual([])
    expect((await answerAs(THEO, { code: 'T', answer: 'undo' })).status).toBe(409)
  })

  it('a decided answer is final for the rep', async () => {
    await answerAs(THEO, { code: 'T', answer: 'yes' })
    st.tables.rep_code_answers[0].decision = 'declined'
    expect((await answerAs(THEO, { code: 'T', answer: 'yes' })).status).toBe(409)
    expect((await answerAs(THEO, { code: 'T', answer: 'undo' })).status).toBe(409)
    expect(answers()).toEqual([`T:${THEO}:yes:declined`])
  })

  it('before migration 0109: a clear message, nothing saved', async () => {
    st.missing = ['rep_code_answers']
    const res = await answerAs(THEO, { code: 'T', answer: 'yes' })
    expect(res.status).toBe(503)
    expect((await res.json()).error).toMatch(/0109/)
  })
})

describe('the office approves or declines (/admin/api/customer-reps)', () => {
  const admin = (body: unknown) => post(adminPost, '/admin/api/customer-reps', body)

  it('approve maps the code to that rep and declines anyone else who said yes', async () => {
    await answerAs(THEO, { code: 'T', answer: 'yes' })
    await answerAs(ANA, { code: 'T', answer: 'yes' })
    await answerAs(JACQUI, { code: 'T', answer: 'no' })
    expect((await admin({ action: 'answer', initials: 'T', repEmail: THEO, decision: 'approve' })).status).toBe(200)
    expect(st.tables.qb_rep_map).toMatchObject([{ initials: 'T', rep_email: THEO }])
    expect(answers()).toEqual([`T:${ANA}:yes:declined`, `T:${JACQUI}:no:-`, `T:${THEO}:yes:approved`])
    expect(st.audits.map((a) => a.action)).toEqual(['qb_rep_mapped'])
  })

  it('decline records it and maps nothing; a second decline is refused', async () => {
    await answerAs(THEO, { code: 'TLSHO', answer: 'yes' })
    expect((await admin({ action: 'answer', initials: 'TLSHO', repEmail: THEO, decision: 'decline' })).status).toBe(200)
    expect(st.tables.qb_rep_map ?? []).toEqual([])
    expect(answers()).toEqual([`TLSHO:${THEO}:yes:declined`])
    expect((await admin({ action: 'answer', initials: 'TLSHO', repEmail: THEO, decision: 'decline' })).status).toBe(409)
    expect((await admin({ action: 'answer', initials: 'TLSHO', repEmail: THEO, decision: 'maybe' })).status).toBe(400)
    expect((await admin({ action: 'answer', initials: 'TLSHO', repEmail: 'nobody@example.com', decision: 'approve' })).status).toBe(400)
  })

  it('mapping a code directly settles the waiting answers too', async () => {
    await answerAs(THEO, { code: 'T', answer: 'yes' })
    await answerAs(ANA, { code: 'T', answer: 'yes' })
    expect((await admin({ action: 'map', initials: 'T', repEmail: ANA })).status).toBe(200)
    expect(answers()).toEqual([`T:${ANA}:yes:approved`, `T:${THEO}:yes:declined`])
  })

  it('mapping still works before migration 0109', async () => {
    st.missing = ['rep_code_answers']
    expect((await admin({ action: 'map', initials: 'T', repEmail: ANA })).status).toBe(200)
    expect(st.tables.qb_rep_map).toMatchObject([{ initials: 'T', rep_email: ANA }])
  })
})

describe('RepCodeQuestions (rep home)', () => {
  it('shows each code with its QuickBooks name, examples and labelled buttons, and what is waiting', () => {
    const html = renderToStaticMarkup(createElement(RepCodeQuestions, {
      questions: [{ code: 'T', name: 'Theo Park', customers: 40, examples: ['Alpha Mart', 'Zed Shop'], why: 'name' }],
      waiting: [{ code: 'TLSHO', repEmail: THEO, answer: 'yes', qbName: 'Theo Lin', answeredAt: '2026-12-08T10:00:00Z', decision: null }],
    }))
    expect(html).toContain('Theo Park')
    expect(html).toContain('40 customers')
    expect(html).toContain('For example: Alpha Mart, Zed Shop')
    expect(html).toContain('aria-label="Yes, that&#x27;s me: T"')
    expect(html).toContain('aria-label="Not me: T"')
    expect(html).toContain('aria-label="Take back your answer for TLSHO"')
  })
  it('renders nothing when there is nothing to ask', () => {
    expect(renderToStaticMarkup(createElement(RepCodeQuestions, { questions: [], waiting: [] }))).toBe('')
  })
})
