// The office's view of customers gone quiet (/admin/gone-quiet): every
// QuickBooks customer who bought in the last 12 months but has had no invoice
// for 60+ / 90+ days, by QuickBooks Rep code, from the invoice history
// (migration 0105, lib/customer-activity.ts). Reps see their own slice on
// /rep/customers; this works before any Rep code is matched to a rep.
import { initialsKey, type CustomerWithRep } from '@/lib/customer-reps'
import { daysSince, type CustomerActivity } from '@/lib/customer-activity'

export const NO_CODE = '(no Rep)'
export type QuietDays = 60 | 90
export const parseDays = (v: string | undefined): QuietDays => (v === '90' ? 90 : 60)

export interface QuietRow {
  listId: string
  name: string
  code: string
  rep: string | null
  last: string
  days: number
  count: number
  totalCents: number
  email: string | null
  phone: string | null
}

export const codeOf = (c: Pick<CustomerWithRep, 'salesRep'>) => initialsKey(c.salesRep) || NO_CODE

/** Quiet customers, biggest 12-month buyers first. `code` filters to one Rep code; `q` searches name/email/phone. */
export function quietRows(
  customers: CustomerWithRep[],
  activity: Map<string, CustomerActivity>,
  opts: { days: QuietDays; code?: string; q?: string },
  now = new Date(),
): QuietRow[] {
  const q = (opts.q ?? '').trim().toLowerCase()
  const out: QuietRow[] = []
  for (const c of customers) {
    const a = activity.get(c.listId)
    if (!a || a.count === 0) continue
    const d = daysSince(a.last, now)
    if (d < opts.days) continue
    const code = codeOf(c)
    if (opts.code && code !== opts.code) continue
    const name = c.companyName || c.fullName
    if (q && ![name, c.fullName, c.email, c.phone].some((v) => (v ?? '').toLowerCase().includes(q))) continue
    out.push({ listId: c.listId, name, code, rep: c.rep, last: a.last, days: d, count: a.count, totalCents: a.totalCents, email: c.email, phone: c.phone })
  }
  return out.sort((x, y) => y.totalCents - x.totalCents || x.name.localeCompare(y.name))
}

export interface CodeSummary {
  code: string
  /** The rep these customers go to now (site assignment or mapped code), when all agree. */
  rep: string | null
  buyers: number
  quiet: number
  quietCents: number
}

/** Per Rep code: buyers in 12 months, how many have gone quiet, and what those bought. Biggest quiet value first. */
export function quietByCode(customers: CustomerWithRep[], activity: Map<string, CustomerActivity>, days: QuietDays, now = new Date()): CodeSummary[] {
  const m = new Map<string, CodeSummary & { reps: Set<string | null> }>()
  for (const c of customers) {
    const a = activity.get(c.listId)
    if (!a || a.count === 0) continue
    const code = codeOf(c)
    const g = m.get(code) ?? { code, rep: null, buyers: 0, quiet: 0, quietCents: 0, reps: new Set() }
    g.buyers++
    g.reps.add(c.rep)
    if (daysSince(a.last, now) >= days) { g.quiet++; g.quietCents += a.totalCents }
    m.set(code, g)
  }
  return [...m.values()]
    .map(({ reps, ...g }) => ({ ...g, rep: reps.size === 1 ? [...reps][0] : null }))
    .sort((x, y) => y.quietCents - x.quietCents || y.quiet - x.quiet)
}

/** CSV for Excel: commas quoted, leading = + - @ defused. `lastCall` adds the latest follow-up call per customer. */
export function quietCsv(rows: QuietRow[], lastCall?: (listId: string) => { date: string; outcome: string; by: string; note: string } | null): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '')
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
  }
  const head = ['Customer', 'Rep code (QuickBooks)', 'Rep', 'Last invoice', 'Days since', 'Invoices (12 mo)', 'Bought (12 mo)', 'Email', 'Phone', 'QuickBooks ListID', ...(lastCall ? ['Last call', 'Call outcome', 'Called by', 'Call note'] : [])]
  const lines = rows.map((r) => {
    const call = lastCall?.(r.listId)
    const extra = lastCall ? [call?.date ?? '', call?.outcome ?? '', call?.by ?? '', call?.note ?? ''] : []
    return [r.name, r.code, r.rep ?? '', r.last, r.days, r.count, (r.totalCents / 100).toFixed(2), r.email ?? '', r.phone ?? '', r.listId, ...extra].map(esc).join(',')
  })
  return [head.join(','), ...lines].join('\r\n') + '\r\n'
}
