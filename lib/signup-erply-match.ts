// Likely Erply customer for a website sign-up whose email doesn't match Erply
// (most don't: gmail/yahoo sign-ups, or another address than Erply has).
// Moved from data/match-signups-to-erply-20261207.mjs. Pure.
//
// Signals, strongest first:
//   100 same email inside a multi-address Erply email field
//    90 same company email domain (never free mail, never our own domain)
//    85 same company name (after dropping Inc/LLC/store/...)
//    60 similar company name (word overlap >= 0.6)
//    55 same person name (every signup name word in the Erply name)

export interface ErplyMatchRow {
  customer_id: number
  email: string | null
  name: string | null
  company: string | null
  group_name: string | null
}

export type MatchConfidence = 'HIGH' | 'GOOD' | 'POSSIBLE'

export interface SignupMatch {
  erply: ErplyMatchRow
  score: number
  confidence: MatchConfidence
  why: string[]
}

/** Free mail and our own domains: a shared domain there says nothing. */
export const NON_COMPANY_DOMAINS = new Set([
  'gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'aol.com', 'icloud.com', 'live.com', 'msn.com', 'me.com',
  'comcast.net', 'att.net', 'sbcglobal.net', 'ymail.com', 'protonmail.com', 'mail.com', 'verizon.net', 'gmx.com',
  'example.com', 'ly-usa.com', 'lyusa.app',
])
const STOP = new Set(['inc', 'llc', 'co', 'corp', 'corporation', 'company', 'ltd', 'the', 'and', 'store', 'shop', 'shoppe', 'boutique',
  'gifts', 'gift', 'flowers', 'florist', 'floral', 'wholesale', 'usa', 'us', 'of', 'a', 'dba', 'enterprises', 'group', 'trading'])

const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()
const companyWords = (s: string | null | undefined) => norm(s).split(' ').filter((w) => w.length > 1 && !STOP.has(w))
export const domainOf = (email: string | null | undefined) => (email ?? '').toLowerCase().trim().split('@')[1] ?? ''
function jaccard(a: string[], b: string[]): number {
  const x = new Set(a), y = new Set(b)
  if (!x.size || !y.size) return 0
  let both = 0
  for (const w of x) if (y.has(w)) both++
  return both / (x.size + y.size - both)
}
export function confidenceOf(score: number): MatchConfidence {
  return score >= 90 ? 'HIGH' : score >= 80 ? 'GOOD' : 'POSSIBLE'
}

/** Up to `limit` candidates, best first. */
export function matchSignupToErply(
  signup: { email: string; name?: string | null; company?: string | null },
  erply: ErplyMatchRow[],
  limit = 3,
): SignupMatch[] {
  const email = signup.email.toLowerCase().trim()
  const found = new Map<number, { erply: ErplyMatchRow; score: number; why: string[] }>()
  const add = (e: ErplyMatchRow, score: number, why: string) => {
    const c = found.get(e.customer_id) ?? { erply: e, score: 0, why: [] }
    c.score = Math.max(c.score, score)
    if (!c.why.includes(why)) c.why.push(why)
    found.set(e.customer_id, c)
  }
  const domain = domainOf(email)
  const company = companyWords(signup.company)
  const person = norm(signup.name).split(' ').filter((w) => w.length > 1)
  for (const e of erply) {
    const addresses = (e.email ?? '').toLowerCase().split(/[;, ]+/).filter(Boolean)
    if (addresses.length > 1 && addresses.includes(email)) add(e, 100, 'same email (in a multi-address Erply field)')
    if (domain && !NON_COMPANY_DOMAINS.has(domain) && addresses.some((a) => domainOf(a) === domain)) add(e, 90, `same company email domain @${domain}`)
    if (company.length) {
      const j = jaccard(company, companyWords(e.company || e.name))
      if (j === 1) add(e, 85, `same company name ("${e.company || e.name}")`)
      else if (j >= 0.6) add(e, 60, `similar company name ("${e.company || e.name}")`)
    }
    if (person.length >= 2) {
      const en = norm(e.name).split(' ')
      if (person.every((w) => en.includes(w))) add(e, 55, `same person name ("${e.name}")`)
    }
  }
  return [...found.values()]
    .sort((a, b) => b.score - a.score || b.why.length - a.why.length)
    .slice(0, limit)
    .map((c) => ({ ...c, confidence: confidenceOf(c.score) }))
}
