import { describe, expect, it } from 'vitest'
import {
  appliedSynonyms,
  normalizeSynonymWord,
  parseSynonymInput,
  searchTerms,
  suggestSearch,
  synonymCandidates,
  wordOrFilter,
} from '@/lib/search-terms'

// Admin search synonyms (migration 0099): an extra map on top of SEARCH_SYNONYMS.

describe('normalizeSynonymWord / parseSynonymInput', () => {
  it('stores one lowercase word', () => {
    expect(normalizeSynonymWord('  Balloon ')).toBe('balloon')
    expect(normalizeSynonymWord('t-rex')).toBe('t-rex')
    expect(normalizeSynonymWord('two words')).toBeNull()
    expect(normalizeSynonymWord('50%')).toBeNull() // would break the PostgREST filter
    expect(normalizeSynonymWord('a,b')).toBeNull()
    expect(normalizeSynonymWord(42)).toBeNull()
  })

  it('accepts a comma or space list, drops blanks, duplicates and the term itself', () => {
    expect(parseSynonymInput('Balloon', 'balloons, latex  balloons,, BALLOON')).toEqual({ ok: true, term: 'balloon', expandsTo: ['balloons', 'latex'] })
    expect(parseSynonymInput('capybara', ['bear', 'Plush'])).toEqual({ ok: true, term: 'capybara', expandsTo: ['bear', 'plush'] })
  })

  it('refuses phrases, filter characters, nothing to find, and more than 10', () => {
    const err = (t: unknown, e: unknown) => { const r = parseSynonymInput(t, e); return r.ok ? null : r.error }
    expect(err('pipe cleaner', 'chenille')).toMatch(/one word/)
    expect(err('balloon', 'latex(balloons)')).toMatch(/isn't a single word/)
    expect(err('balloon', '')).toMatch(/at least one/)
    expect(err('balloon', 'balloon')).toMatch(/at least one/)
    expect(err('x1', Array.from({ length: 11 }, (_, i) => `w${i}`))).toMatch(/At most 10/)
  })
})

describe('searching with admin synonyms', () => {
  const extra = { balloon: ['balloons', 'latex'], capybara: ['bear'] }

  it('broadens a word, including through its plural', () => {
    expect(searchTerms('balloon', extra)).toEqual(expect.arrayContaining(['balloon', 'balloons', 'latex']))
    expect(searchTerms('capybaras', extra)).toEqual(expect.arrayContaining(['capybara', 'bear']))
    expect(searchTerms('balloon')).not.toContain('latex') // nothing without the map
  })

  it('goes into the PostgREST filter as extra ilike terms only', () => {
    const f = wordOrFilter('capybara', ['name', 'sku'])
    const g = wordOrFilter('capybara', ['name', 'sku'], undefined, extra)
    expect(f).not.toContain('bear')
    expect(g).toContain('name.ilike.%bear%')
    expect(g).toContain('name.ilike.%capybara%') // the word itself still matches (exact hits too)
  })

  it('keeps the built-in synonyms', () => {
    expect(searchTerms('journal', extra)).toContain('notebook')
  })

  it('says which words a synonym applied to', () => {
    expect(appliedSynonyms('Red balloon set', extra)).toEqual([{ word: 'balloon', expandsTo: ['balloons', 'latex'] }])
    expect(appliedSynonyms('red set', extra)).toEqual([])
    expect(appliedSynonyms('balloon', undefined)).toEqual([])
  })

  it('"Did you mean" leaves a word an admin synonym already handles alone', () => {
    const vocab = new Map([['bear', 10], ['balloons', 4]])
    expect(suggestSearch('capybara', vocab)).toBeNull() // unknown, nothing close
    expect(suggestSearch('capybara', vocab, extra)).toBeNull() // known via the synonym, not re-corrected
  })
})

describe('synonymCandidates', () => {
  const vocab = new Map([['balloons', 30], ['balloon', 3], ['ballerina', 2], ['bear', 50], ['squishy', 40]])
  it('suggests the closest catalog words first, then words sharing its start', () => {
    expect(synonymCandidates('baloon', vocab)).toEqual(['balloon', 'balloons'])
    expect(synonymCandidates('ballon', vocab).slice(0, 2)).toEqual(expect.arrayContaining(['balloon']))
    expect(synonymCandidates('xy', vocab)).toEqual([])
  })
})
