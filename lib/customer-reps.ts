// Customers' sales reps (migration 0101). The customer list is QuickBooks'
// (qb_customer_directory, ~4,800 rows). A customer's EFFECTIVE rep is, in order:
//   1. a rep set on the website for that QuickBooks customer
//      (customer_rep_assignments; set on /admin/customer-reps), else
//   2. the customer's Rep in QuickBooks (qb_customer_directory.sales_rep,
//      initials) mapped to a rep account (qb_rep_map), else
//   3. the rep on the customer's website profile (customers.assigned_rep_email,
//      matched by email), else
//   4. none.
// One-way: nothing is written back to QuickBooks.

import type { CodeEvidence } from '@/lib/rep-code-suggestions'
import { readPages } from '@/lib/paged'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export type RepSource = 'site' | 'quickbooks' | 'profile'
export const REP_SOURCE_LABEL: Record<RepSource, string> = {
  site: 'Set on the website',
  quickbooks: 'QuickBooks',
  profile: 'Website profile',
}

export interface DirectoryCustomer {
  listId: string
  fullName: string
  companyName: string | null
  email: string | null
  phone: string | null
  salesRep: string | null
}

export interface RepContext {
  assignments: Map<string, string> // listId -> rep email
  initialsMap: Map<string, string> // INITIALS -> rep email
  profileRepByEmail: Map<string, string> // email -> rep email
}

export interface CustomerWithRep extends DirectoryCustomer {
  rep: string | null
  source: RepSource | null
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** Every usable address in a QuickBooks email field (it can hold several). */
export function emailsOf(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(/[;,\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => EMAIL_RE.test(e))
}

/** What QuickBooks lacks for a customer: no usable email, no phone with an area code. */
export function missingInfo(c: Pick<DirectoryCustomer, 'email' | 'phone'>): ('email' | 'phone')[] {
  const out: ('email' | 'phone')[] = []
  if (emailsOf(c.email).length === 0) out.push('email')
  if ((c.phone ?? '').replace(/\D/g, '').length < 10) out.push('phone')
  return out
}

export const initialsKey = (s: string | null | undefined) => (s ?? '').trim().toUpperCase()

export function effectiveRep(c: DirectoryCustomer, ctx: RepContext): { email: string; source: RepSource } | null {
  const site = ctx.assignments.get(c.listId)
  if (site) return { email: site, source: 'site' }
  const mapped = c.salesRep ? ctx.initialsMap.get(initialsKey(c.salesRep)) : undefined
  if (mapped) return { email: mapped, source: 'quickbooks' }
  for (const e of emailsOf(c.email)) {
    const p = ctx.profileRepByEmail.get(e)
    if (p) return { email: p, source: 'profile' }
  }
  return null
}

export function withReps(customers: DirectoryCustomer[], ctx: RepContext): CustomerWithRep[] {
  return customers.map((c) => {
    const r = effectiveRep(c, ctx)
    return { ...c, rep: r?.email ?? null, source: r?.source ?? null }
  })
}

export interface RepFilter {
  rep?: string // 'none' | 'any' | a rep email | '' (all)
  source?: string // RepSource | ''
  q?: string
}

export function filterCustomers(list: CustomerWithRep[], f: RepFilter): CustomerWithRep[] {
  const q = (f.q ?? '').trim().toLowerCase()
  const digits = q.replace(/\D/g, '')
  return list.filter((c) => {
    if (f.rep === 'none' && c.rep) return false
    if (f.rep === 'any' && !c.rep) return false
    if (f.rep && f.rep !== 'none' && f.rep !== 'any' && c.rep !== f.rep) return false
    if (f.source && c.source !== f.source) return false
    if (q) {
      const hay = `${c.fullName} ${c.companyName ?? ''} ${c.email ?? ''}`.toLowerCase()
      const phoneHit = digits.length >= 4 && (c.phone ?? '').replace(/\D/g, '').includes(digits)
      if (!hay.includes(q) && !phoneHit) return false
    }
    return true
  })
}

/** Each distinct QuickBooks Rep value with its customer count and mapping. */
export function initialsSummary(customers: DirectoryCustomer[], initialsMap: Map<string, string>): { initials: string; customers: number; repEmail: string | null }[] {
  const counts = new Map<string, number>()
  for (const c of customers) {
    const k = initialsKey(c.salesRep)
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  return [...counts].map(([initials, n]) => ({ initials, customers: n, repEmail: initialsMap.get(initials) ?? null })).sort((a, b) => b.customers - a.customers)
}

const isMissing = (e: { code?: string } | null | undefined) => !!e && (e.code === 'PGRST205' || e.code === '42P01' || e.code === '42703' || e.code === 'PGRST204')

// Several 1,000-row pages per round trip (lib/paged.ts): the customer list is
// ~5,000 rows, read on every My customers / gone-quiet / customer-reps view.
const readAll = <T,>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { code?: string; message?: string } | null }>) => readPages<T>(page)

type DirRow = { qb_customer_list_id: string; full_name: string; company_name: string | null; email: string | null; phone: string | null; sales_rep?: string | null }

export interface CustomerRepData {
  customers: CustomerWithRep[]
  ctx: RepContext
  /** Migration 0101 isn't applied (sales_rep column or the new tables missing). */
  migrationMissing: boolean
}

/** Every QuickBooks customer with its effective rep. Pages through the 1,000-row cap. */
export async function loadCustomerReps(db: Db): Promise<CustomerRepData> {
  let migrationMissing = false
  let dir = await readAll<DirRow>((a, b) => db.from('qb_customer_directory').select('qb_customer_list_id, full_name, company_name, email, phone, sales_rep').order('full_name').order('qb_customer_list_id').range(a, b))
  if (dir.error && isMissing(dir.error)) {
    migrationMissing = true
    dir = await readAll<DirRow>((a, b) => db.from('qb_customer_directory').select('qb_customer_list_id, full_name, company_name, email, phone').order('full_name').order('qb_customer_list_id').range(a, b))
  }
  if (dir.error) throw new Error(dir.error.message ?? 'could not read the QuickBooks customer list')

  const [map, asg, prof] = await Promise.all([
    readAll<{ initials: string; rep_email: string }>((a, b) => db.from('qb_rep_map').select('initials, rep_email').order('initials').range(a, b)),
    readAll<{ qb_customer_list_id: string; rep_email: string }>((a, b) => db.from('customer_rep_assignments').select('qb_customer_list_id, rep_email').order('qb_customer_list_id').range(a, b)),
    readAll<{ email: string; assigned_rep_email?: string | null }>((a, b) => db.from('customers').select('email, assigned_rep_email').order('email').range(a, b)),
  ])
  if (isMissing(map.error) || isMissing(asg.error)) migrationMissing = true

  const ctx: RepContext = {
    assignments: new Map(asg.error ? [] : asg.rows.map((r) => [r.qb_customer_list_id, r.rep_email.toLowerCase()])),
    initialsMap: new Map(map.error ? [] : map.rows.map((r) => [initialsKey(r.initials), r.rep_email.toLowerCase()])),
    profileRepByEmail: new Map(prof.error ? [] : prof.rows.filter((r) => r.assigned_rep_email).map((r) => [r.email.toLowerCase(), String(r.assigned_rep_email).toLowerCase()])),
  }
  const customers: DirectoryCustomer[] = dir.rows.map((r) => ({
    listId: r.qb_customer_list_id,
    fullName: r.full_name,
    companyName: r.company_name,
    email: r.email,
    phone: r.phone,
    salesRep: r.sales_rep ?? null,
  }))
  return { customers: withReps(customers, ctx), ctx, migrationMissing }
}

/** One QuickBooks customer with its effective rep, or null if no such customer. */
export async function loadOneCustomerRep(db: Db, listId: string): Promise<CustomerWithRep | null> {
  const cols = 'qb_customer_list_id, full_name, company_name, email, phone'
  let res = await db.from('qb_customer_directory').select(`${cols}, sales_rep`).eq('qb_customer_list_id', listId).maybeSingle()
  if (res.error && isMissing(res.error)) res = await db.from('qb_customer_directory').select(cols).eq('qb_customer_list_id', listId).maybeSingle()
  if (res.error) throw new Error(res.error.message ?? 'could not read the QuickBooks customer')
  const r = res.data as DirRow | null
  if (!r) return null
  const c: DirectoryCustomer = { listId: r.qb_customer_list_id, fullName: r.full_name, companyName: r.company_name, email: r.email, phone: r.phone, salesRep: r.sales_rep ?? null }
  const emails = emailsOf(c.email)
  const [asg, map, prof] = await Promise.all([
    db.from('customer_rep_assignments').select('qb_customer_list_id, rep_email').eq('qb_customer_list_id', listId),
    c.salesRep ? db.from('qb_rep_map').select('initials, rep_email').eq('initials', initialsKey(c.salesRep)) : Promise.resolve({ data: [] }),
    emails.length ? db.from('customers').select('email, assigned_rep_email').in('email', emails) : Promise.resolve({ data: [] }),
  ])
  const ctx: RepContext = {
    assignments: new Map(((asg.data ?? []) as { qb_customer_list_id: string; rep_email: string }[]).map((a) => [a.qb_customer_list_id, a.rep_email.toLowerCase()])),
    initialsMap: new Map(((map.data ?? []) as { initials: string; rep_email: string }[]).map((m) => [initialsKey(m.initials), m.rep_email.toLowerCase()])),
    profileRepByEmail: new Map(((prof.data ?? []) as { email: string; assigned_rep_email?: string | null }[]).filter((p) => p.assigned_rep_email).map((p) => [p.email.toLowerCase(), String(p.assigned_rep_email).toLowerCase()])),
  }
  return withReps([c], ctx)[0]
}

/**
 * The QuickBooks-side rep for an email (site assignment, else mapped QuickBooks
 * Rep), for order auto-assignment when the customer has no website-profile rep.
 * Never throws: before 0101, or on any error, returns null.
 */
export async function quickbooksRepForEmail(db: Db, email: string | null | undefined): Promise<string | null> {
  try {
    const e = (email ?? '').trim().toLowerCase()
    if (!EMAIL_RE.test(e)) return null
    const like = `%${e.replace(/[\\%_]/g, (m) => `\\${m}`)}%`
    const { data: rows, error } = await db.from('qb_customer_directory').select('qb_customer_list_id, email, sales_rep').ilike('email', like).limit(20)
    if (error || !rows?.length) return null
    const matches = (rows as { qb_customer_list_id: string; email: string | null; sales_rep: string | null }[]).filter((r) => emailsOf(r.email).includes(e))
    if (!matches.length) return null
    const ids = matches.map((r) => r.qb_customer_list_id)
    const { data: asg } = await db.from('customer_rep_assignments').select('qb_customer_list_id, rep_email').in('qb_customer_list_id', ids)
    const site = (asg ?? [])[0]?.rep_email
    if (site) return String(site).toLowerCase()
    const initials = [...new Set(matches.map((r) => initialsKey(r.sales_rep)).filter(Boolean))]
    if (!initials.length) return null
    const { data: map } = await db.from('qb_rep_map').select('initials, rep_email').in('initials', initials)
    const reps = [...new Set(((map ?? []) as { rep_email: string }[]).map((m) => m.rep_email.toLowerCase()))]
    return reps.length === 1 ? reps[0] : null // several QuickBooks records disagree: don't guess
  } catch {
    return null
  }
}

/**
 * Evidence for suggesting a rep for each QuickBooks Rep code
 * (lib/rep-code-suggestions.ts): website orders a rep placed or owns, and
 * website profiles assigned to a rep, for customers carrying that code.
 * Matched by email. Best-effort: any read error just means less evidence.
 */
export async function loadCodeEvidence(db: Db, customers: DirectoryCustomer[], profileRepByEmail: Map<string, string>, reps: string[]): Promise<CodeEvidence> {
  const codeByEmail = new Map<string, string>()
  for (const c of customers) {
    const code = initialsKey(c.salesRep)
    if (code) for (const e of emailsOf(c.email)) codeByEmail.set(e, code)
  }
  const active = new Set(reps)
  const out: CodeEvidence = new Map()
  const add = (email: string | null | undefined, rep: string | null | undefined, kind: 'orders' | 'profiles') => {
    const code = codeByEmail.get(String(email ?? '').trim().toLowerCase())
    const r = String(rep ?? '').trim().toLowerCase()
    if (!code || !active.has(r)) return
    const byRep = out.get(code) ?? new Map()
    const cur = byRep.get(r) ?? { orders: 0, profiles: 0 }
    cur[kind]++
    byRep.set(r, cur)
    out.set(code, byRep)
  }
  const orders = await readAll<{ customer_email: string | null; placed_by_rep: string | null; assigned_rep_email: string | null }>((a, b) =>
    db.from('order_requests').select('customer_email, placed_by_rep, assigned_rep_email').range(a, b))
  for (const o of orders.rows) add(o.customer_email, active.has(String(o.placed_by_rep ?? '').toLowerCase()) ? o.placed_by_rep : o.assigned_rep_email, 'orders')
  for (const [email, rep] of profileRepByEmail) add(email, rep, 'profiles')
  return out
}
