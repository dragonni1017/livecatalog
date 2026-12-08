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
  /** Set when QuickBooks names a different person for the same login: shown, never applied by "Use all". */
  caution?: string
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
const SHOW_WORDS = new Set(['show', 'shw'])
const nameWords = (personName: string) => personName.toLowerCase().split(/[^a-z]+/).filter((w) => w && !SHOW_WORDS.has(w))

export function nameFitsLogin(personName: string, login: string): boolean {
  const words = nameWords(personName)
  if (!words.length || !login) return false
  const first = words[0]
  // first name alone, any two of the words joined either way ("Janet Garcia
  // Luna" -> janetgarcia, "LAI CONG" -> conglai), initial + another word, all of them.
  const forms = new Set([first, words.join('')])
  for (let i = 0; i < words.length; i++) {
    for (let j = 0; j < words.length; j++) {
      if (i === j) continue
      forms.add(words[i] + words[j])
      forms.add(words[i][0] + words[j])
      forms.add(words[i] + words[j][0])
    }
  }
  // A one-word name ("janet show" -> janet) also fits a login that starts with it.
  return forms.has(login) || (words.length === 1 && first.length >= 4 && login.startsWith(first))
}

/**
 * Same person? One name's words all appear in the other, in any order:
 * "Sibia" / "SIBIA SERVIN", "Cong Lai" / "LAI CONG", "janet show" / "Janet
 * Garcia Luna": yes. "Claire Lu" / "Claire M Martinsen": no.
 */
export function samePerson(a: string, b: string): boolean {
  const x = new Set(nameWords(a)), y = new Set(nameWords(b))
  if (!x.size || !y.size) return false
  const [small, big] = x.size <= y.size ? [x, y] : [y, x]
  return [...small].every((w) => big.has(w))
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
      if (byName.length === 1) {
        // Another QuickBooks rep with a different person's name fits the same
        // login (two Claires, two Tonys): only one of them is that login.
        const others = [...(input.qbNames ?? [])]
          .filter(([c, n]) => c !== code && n && nameFitsLogin(n, loginName(byName[0])) && !samePerson(n, qbName))
          .map(([c, n]) => `${n} (${c})`)
        out.set(code, {
          repEmail: byName[0],
          why: `QuickBooks says this is ${qbName}`,
          ...(others.length ? { caution: `QuickBooks also has ${[...new Set(others)].join(', ')} for this login. Check which person ${loginName(byName[0])} is.` } : {}),
        })
      }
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
