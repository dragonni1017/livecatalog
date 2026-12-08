import { describe, expect, it } from 'vitest'
import { baseCode, codeFitsName, suggestReps, type CodeEvidence } from '../lib/rep-code-suggestions'

// Suggested rep logins for QuickBooks Rep codes (/admin/customer-reps).
const REPS = ['jamesgreer@example.com', 'jolene@example.com', 'jacqui@example.com', 'theo@example.com', 'clara@example.com', 'colinlee@example.com', 'kendra@example.com', 'sasha@example.com', 'sale@ly-usa.com']
const ev = (rows: [string, string, number, number][]): CodeEvidence => {
  const m: CodeEvidence = new Map()
  for (const [code, rep, orders, profiles] of rows) {
    const r = m.get(code) ?? new Map()
    r.set(rep, { orders, profiles })
    m.set(code, r)
  }
  return m
}
const run = (codes: string[], opts: { mapped?: [string, string][]; evidence?: CodeEvidence } = {}) =>
  Object.fromEntries([...suggestReps({ codes, mapped: new Map(opts.mapped ?? []), reps: REPS, evidence: opts.evidence ?? new Map() })].map(([k, v]) => [k, `${v.repEmail.split('@')[0]}: ${v.why}`]))

describe('codes and names', () => {
  it('reads show-account codes as their base code', () => {
    expect([baseCode('JGSHO'), baseCode('ELSH'), baseCode('S'), baseCode('SH'), baseCode('CML/S')]).toEqual(['JG', 'EL', 'S', 'SH', 'CML/S'])
  })
  it('fits initials to login names', () => {
    expect(codeFitsName('JG', 'jamesgreer')).toBe(true)
    expect(codeFitsName('JO', 'jolene')).toBe(true)
    expect(codeFitsName('JO', 'jacqui')).toBe(false)
    expect(codeFitsName('JACKY', 'jacqui')).toBe(true)
    expect(codeFitsName('KY', 'kendra')).toBe(false)
    expect(codeFitsName('C/J', 'clara')).toBe(false)
    expect(codeFitsName('', 'theo')).toBe(false)
  })
})

describe('suggestReps', () => {
  it('suggests by initials only when exactly one login fits', () => {
    expect(run(['JO', 'T', 'CL', 'KY', 'JACKY'])).toEqual({
      JO: 'jolene: initials fit the login name',
      T: 'theo: initials fit the login name',
      JACKY: 'jacqui: initials fit the login name',
      // CL fits clara and colinlee; KY fits nobody
    })
  })

  it('prefers order/profile evidence, with the reason', () => {
    expect(run(['S', 'JG'], { evidence: ev([['S', 'sasha@example.com', 1, 0], ['JG', 'jamesgreer@example.com', 2, 1]]) })).toEqual({
      S: 'sasha: 1 website order of these customers; initials fit too',
      JG: 'jamesgreer: 2 website orders and 1 website profile of these customers; initials fit too',
    })
  })

  it('suggests nothing when evidence and initials point at different reps, or one order is all there is', () => {
    expect(run(['JACKY', 'JASHO'], { evidence: ev([['JACKY', 'colinlee@example.com', 2, 0], ['JASHO', 'kendra@example.com', 1, 0]]) })).toEqual({})
    // ...but two records without a fitting name are enough
    expect(run(['KY'], { evidence: ev([['KY', 'kendra@example.com', 1, 1]]) })).toEqual({ KY: 'kendra: 1 website order and 1 website profile of these customers' })
  })

  it('needs a clear evidence winner', () => {
    expect(run(['KY'], { evidence: ev([['KY', 'kendra@example.com', 2, 0], ['KY', 'theo@example.com', 2, 0]]) })).toEqual({})
  })

  it('a show-account code follows its mapped base code; mapped codes and inactive reps get nothing', () => {
    expect(run(['JGSHO', 'JG', 'TLSHO'], { mapped: [['JG', 'jamesgreer@example.com'], ['TL', 'gone@example.com']] })).toEqual({
      JGSHO: 'jamesgreer: same rep as JG',
    })
    expect(run(['T'], { evidence: ev([['T', 'gone@example.com', 5, 0]]) })).toEqual({ T: 'theo: initials fit the login name' })
  })

  it('uses the base code’s evidence for a show-account code', () => {
    expect(run(['JGSHO'], { evidence: ev([['JG', 'jamesgreer@example.com', 2, 0]]) })).toEqual({ JGSHO: 'jamesgreer: 2 website orders of these customers; initials fit too' })
  })
})
