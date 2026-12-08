// Suggested rep logins for unmapped QuickBooks Rep codes (/admin/customer-reps).
// Only suggestions: nothing is saved until someone clicks Use. Each carries
// the reason shown next to it. Pure; lib/customer-reps.ts loads the inputs.
//
// In order:
//  1. A show-account code ("JGSHO", "ELSH") follows its base code ("JG", "EL")
//     once that one is mapped.
//  1b. QuickBooks' sales rep list names the person (migration 0108): the one
//     login that fits the name. If it fits none or several, no suggestion.
//  2. Evidence: website orders and profiles of customers with this code that
//     a rep placed, owns or is assigned to. The rep with the most wins, if
//     there's a clear winner AND either the initials fit that rep or there's
//     more than one record. If the initials fit a different rep: nothing.
//  3. Initials: the code's letters fit exactly one rep's login name (first
//     letter, then the rest in order: JG -> janetgarcia, JO -> johana; four or
//     more letters read as a name: JACKY -> jackie). Two fits = no suggestion.

export interface RepSuggestion {
  repEmail: string
  why: string
}

/** Rep email -> how many orders / profiles of this code's customers point at it. */
export type CodeEvidence = Map<string, Map<string, { orders: number; profiles: number }>>

/** "JGSHO" -> "JG", "ELSH" -> "EL"; anything else unchanged. */
export function baseCode(code: string): string {
  const m = code.match(/^(.+?)(SHO|SH)$/)
  return m && m[1].length >= 1 ? m[1] : code
}

const loginName = (email: string) => email.split('@')[0].toLowerCase().replace(/[^a-z]/g, '')

/** Does a Rep code's letters fit this login name? */
export function codeFitsName(code: string, name: string): boolean {
  const c = code.toLowerCase().replace(/[^a-z]/g, '')
  if (!c || !name) return false
  if (c.length >= 4) return name.startsWith(c.slice(0, 3))
  if (name[0] !== c[0]) return false
  let i = 1
  for (const ch of name.slice(1)) if (ch === c[i]) i++
  return i >= c.length
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/**
 * Does a person's name (QuickBooks' sales rep list) fit this login name?
 * "Janet Garcia" fits janetgarcia, jgarcia, janet, janetg; "Ruby Lee" fits ruby.
 */
export function nameFitsLogin(personName: string, login: string): boolean {
  const words = personName.toLowerCase().split(/[^a-z]+/).filter(Boolean)
  if (!words.length || !login) return false
  const first = words[0], last = words[words.length - 1]
  const forms = new Set([first, first + last, first[0] + last, first + last[0], words.join('')])
  return forms.has(login) || (first.length >= 3 && login.startsWith(first) && login.length <= first.length + last.length)
}

export function suggestReps(input: {
  codes: string[]
  /** Already mapped: code -> rep email. */
  mapped: Map<string, string>
  /** Active rep logins (lowercased emails). */
  reps: string[]
  evidence: CodeEvidence
  /** Code -> person's name from QuickBooks' sales rep list (migration 0108). */
  qbNames?: Map<string, string | null>
}): Map<string, RepSuggestion> {
  const out = new Map<string, RepSuggestion>()
  const active = new Set(input.reps)
  for (const code of input.codes) {
    if (input.mapped.has(code)) continue
    const base = baseCode(code)

    const baseRep = base !== code ? input.mapped.get(base) : undefined
    if (baseRep && active.has(baseRep)) {
      out.set(code, { repEmail: baseRep, why: `same rep as ${base}` })
      continue
    }

    // QuickBooks says who the code is: that decides. A name that fits no
    // login (someone who has left, or a house account) gets no suggestion;
    // the name is on screen for a person to decide.
    const qbName = input.qbNames?.get(code) ?? (base !== code ? input.qbNames?.get(base) : null) ?? null
    if (qbName) {
      const byName = input.reps.filter((r) => nameFitsLogin(qbName, loginName(r)))
      if (byName.length === 1) out.set(code, { repEmail: byName[0], why: `QuickBooks says this is ${qbName}` })
      continue
    }

    const ev = new Map<string, { orders: number; profiles: number }>()
    for (const k of new Set([code, base])) {
      for (const [rep, c] of input.evidence.get(k) ?? []) {
        if (!active.has(rep)) continue
        const cur = ev.get(rep) ?? { orders: 0, profiles: 0 }
        ev.set(rep, { orders: cur.orders + c.orders, profiles: cur.profiles + c.profiles })
      }
    }
    const ranked = [...ev].map(([rep, c]) => ({ rep, c, n: c.orders + c.profiles })).sort((a, b) => b.n - a.n)
    const fits = input.reps.filter((r) => codeFitsName(base, loginName(r)))
    const top = ranked.length && (ranked.length === 1 || ranked[0].n > ranked[1].n) ? ranked[0] : null
    // Evidence and initials pointing at different reps: a person decides.
    if (top && fits.length === 1 && fits[0] !== top.rep) continue
    // Evidence counts when the initials agree, or when there's more than one
    // record (a single order can be a rep covering for a colleague).
    if (top && (fits.includes(top.rep) || top.n >= 2)) {
      const { rep, c } = top
      const parts = [c.orders && plural(c.orders, 'website order'), c.profiles && plural(c.profiles, 'website profile')].filter(Boolean)
      out.set(code, { repEmail: rep, why: `${parts.join(' and ')} of these customers${fits.includes(rep) ? '; initials fit too' : ''}` })
      continue
    }

    if (fits.length === 1) out.set(code, { repEmail: fits[0], why: 'initials fit the login name' })
  }
  return out
}
