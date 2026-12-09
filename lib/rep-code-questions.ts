// Reps say which QuickBooks Rep code is theirs (migration 0109). The rep home
// page (/rep) asks about unmatched codes that could be them; a "yes" waits on
// /admin/customer-reps until the office approves it (which maps the code in
// qb_rep_map) or declines it. A rep's answer never maps anything by itself.
//
// Who gets asked about a code (repCodeQuestions, pure):
//  - QuickBooks names the person (migration 0108) and the name fits this
//    rep's login: asked. That includes the cases a person has to settle,
//    like two people with the same first name who both fit one login.
//  - The name fits a different login instead: not asked.
//  - No name, or a name that fits no login: asked when the code's letters fit
//    this login (lib/rep-code-suggestions.ts codeFitsName), and the code has
//    at least two letters (one letter fits every login starting with it).
// Codes already mapped, show-account codes whose base code is mapped (Use all
// covers those), and codes this rep has answered are never asked.
import { baseCode, codeFitsName, nameFitsLogin } from '@/lib/rep-code-suggestions'
import { initialsKey, type DirectoryCustomer } from '@/lib/customer-reps'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export const MAX_QUESTIONS = 8

export interface CodeSummary {
  code: string
  customers: number
  /** A few customer names, so the rep can recognise the code. */
  examples: string[]
}

export interface RepCodeQuestion extends CodeSummary {
  name: string | null
  why: 'name' | 'letters'
}

export interface RepCodeAnswer {
  code: string
  repEmail: string
  answer: 'yes' | 'no'
  qbName: string | null
  answeredAt: string
  decision: 'approved' | 'declined' | null
}

const loginName = (email: string) => email.split('@')[0].toLowerCase().replace(/[^a-z]/g, '')

/** Each QuickBooks Rep code with its customer count and the first few names, biggest first. */
export function codeSummaries(customers: Pick<DirectoryCustomer, 'salesRep' | 'companyName' | 'fullName'>[], examples = 3): CodeSummary[] {
  const by = new Map<string, { n: number; names: string[] }>()
  for (const c of customers) {
    const k = initialsKey(c.salesRep)
    if (!k) continue
    const cur = by.get(k) ?? { n: 0, names: [] }
    cur.n++
    cur.names.push(c.companyName || c.fullName)
    by.set(k, cur)
  }
  return [...by]
    .map(([code, v]) => ({ code, customers: v.n, examples: [...new Set(v.names)].sort((a, b) => a.localeCompare(b)).slice(0, examples) }))
    .sort((a, b) => b.customers - a.customers || a.code.localeCompare(b.code))
}

export function repCodeQuestions(input: {
  /** The signed-in rep (lower-cased email). */
  me: string
  /** Active rep logins (lower-cased emails). */
  reps: string[]
  codes: CodeSummary[]
  /** Already mapped: code -> rep email. */
  mapped: Map<string, string>
  /** Code -> person's name from QuickBooks' sales rep list. */
  qbNames: Map<string, string | null>
  /** Codes this rep has already answered. */
  answered: Set<string>
  limit?: number
}): RepCodeQuestion[] {
  const mine = loginName(input.me)
  if (!mine) return []
  const others = input.reps.filter((r) => r !== input.me).map(loginName)
  const out: RepCodeQuestion[] = []
  for (const c of input.codes) {
    if (input.mapped.has(c.code) || input.answered.has(c.code)) continue
    const base = baseCode(c.code)
    if (base !== c.code && input.mapped.has(base)) continue
    const name = input.qbNames.get(c.code) ?? (base !== c.code ? input.qbNames.get(base) : null) ?? null
    let why: RepCodeQuestion['why'] | null = null
    if (name && nameFitsLogin(name, mine)) why = 'name'
    else if (name && others.some((o) => nameFitsLogin(name, o))) why = null
    else if (base.replace(/[^A-Z]/g, '').length >= 2 && codeFitsName(base, mine)) why = 'letters'
    if (why) out.push({ ...c, name, why })
  }
  return out.slice(0, input.limit ?? MAX_QUESTIONS)
}

/** Unmapped codes' answers for /admin/customer-reps: yes answers waiting on the office, and noes. */
export function answersForAdmin(answers: RepCodeAnswer[], mapped: Map<string, string>): Record<string, RepCodeAnswer[]> {
  const out: Record<string, RepCodeAnswer[]> = {}
  for (const a of answers) {
    if (mapped.has(a.code) || a.decision) continue
    ;(out[a.code] ??= []).push(a)
  }
  for (const list of Object.values(out)) list.sort((x, y) => (x.answer === y.answer ? x.answeredAt.localeCompare(y.answeredAt) : x.answer === 'yes' ? -1 : 1))
  return out
}

const isMissing = (e: { code?: string } | null | undefined) => !!e && (e.code === 'PGRST205' || e.code === '42P01')
export const ANSWERS_MIGRATION = 'Not set up yet: run migration 0109_rep_code_answers.sql in the Supabase SQL editor.'

type Row = { code: string; rep_email: string; answer: 'yes' | 'no'; qb_name: string | null; answered_at: string; decision: 'approved' | 'declined' | null }
const toAnswer = (r: Row): RepCodeAnswer => ({ code: r.code, repEmail: r.rep_email, answer: r.answer, qbName: r.qb_name, answeredAt: r.answered_at, decision: r.decision })

/** All answers, or one rep's. available=false before migration 0109 or on a read error. */
export async function loadRepCodeAnswers(db: Db, opts: { rep?: string } = {}): Promise<{ available: boolean; answers: RepCodeAnswer[] }> {
  let q = db.from('rep_code_answers').select('code, rep_email, answer, qb_name, answered_at, decision').order('answered_at').limit(1000)
  if (opts.rep) q = q.eq('rep_email', opts.rep)
  const { data, error } = await q
  if (error) {
    if (!isMissing(error)) console.error('[rep-code-answers]', error.message)
    return { available: false, answers: [] }
  }
  return { available: true, answers: ((data ?? []) as Row[]).map(toAnswer) }
}

export type WriteResult = { ok: true } | { ok: false; status: number; error: string }

/** A rep's yes/no. Refused once the office has decided that answer. */
export async function saveRepCodeAnswer(db: Db, a: { code: string; rep: string; answer: 'yes' | 'no'; qbName: string | null; now?: Date }): Promise<WriteResult> {
  const { data: cur, error: readErr } = await db.from('rep_code_answers').select('decision').eq('code', a.code).eq('rep_email', a.rep).maybeSingle()
  if (isMissing(readErr)) return { ok: false, status: 503, error: ANSWERS_MIGRATION }
  if (readErr) throw new Error(readErr.message)
  if ((cur as { decision: string | null } | null)?.decision) return { ok: false, status: 409, error: 'The office has already decided this one.' }
  const { error } = await db.from('rep_code_answers').upsert({ code: a.code, rep_email: a.rep, answer: a.answer, qb_name: a.qbName, answered_at: (a.now ?? new Date()).toISOString(), decision: null, decided_by: null, decided_at: null })
  if (error) throw new Error(error.message)
  return { ok: true }
}

/** Take back an answer the office hasn't decided yet. */
export async function undoRepCodeAnswer(db: Db, code: string, rep: string): Promise<WriteResult> {
  const { data, error } = await db.from('rep_code_answers').delete().eq('code', code).eq('rep_email', rep).is('decision', null).select('code')
  if (isMissing(error)) return { ok: false, status: 503, error: ANSWERS_MIGRATION }
  if (error) throw new Error(error.message)
  if (!data?.length) return { ok: false, status: 409, error: 'Nothing to take back: the office has already decided it.' }
  return { ok: true }
}

/**
 * The code now belongs to `repEmail` (the office approved an answer, or mapped
 * the code directly): that rep's yes is approved and every other waiting yes
 * for the code is declined. No-op before migration 0109.
 */
export async function settleAnswersForCode(db: Db, code: string, repEmail: string, by: string, now = new Date()): Promise<void> {
  const at = now.toISOString()
  const r1 = await db.from('rep_code_answers').update({ decision: 'approved', decided_by: by, decided_at: at }).eq('code', code).eq('rep_email', repEmail).eq('answer', 'yes').is('decision', null)
  if (r1.error && !isMissing(r1.error)) throw new Error(r1.error.message)
  const r2 = await db.from('rep_code_answers').update({ decision: 'declined', decided_by: by, decided_at: at }).eq('code', code).neq('rep_email', repEmail).eq('answer', 'yes').is('decision', null)
  if (r2.error && !isMissing(r2.error)) throw new Error(r2.error.message)
}

/** The office says no to one rep's yes. */
export async function declineRepCodeAnswer(db: Db, code: string, repEmail: string, by: string, now = new Date()): Promise<WriteResult> {
  const { data, error } = await db.from('rep_code_answers').update({ decision: 'declined', decided_by: by, decided_at: now.toISOString() }).eq('code', code).eq('rep_email', repEmail).eq('answer', 'yes').is('decision', null).select('code')
  if (isMissing(error)) return { ok: false, status: 503, error: ANSWERS_MIGRATION }
  if (error) throw new Error(error.message)
  if (!data?.length) return { ok: false, status: 409, error: 'That answer was already decided or taken back.' }
  return { ok: true }
}

/** Is this a code QuickBooks has (its rep list, or any customer carrying it)? Returns the QuickBooks name if known. */
export async function lookupCode(db: Db, code: string): Promise<{ known: boolean; name: string | null }> {
  const { data: rep } = await db.from('qb_sales_reps').select('name').eq('initial', code).maybeSingle()
  if (rep) return { known: true, name: (rep as { name: string | null }).name ?? null }
  const { data: cust } = await db.from('qb_customer_directory').select('qb_customer_list_id').eq('sales_rep', code).limit(1)
  return { known: !!cust?.length, name: null }
}
