import { describe, expect, it } from 'vitest'
import { COMPARE_MAX, compareHref, orderOptions, parseCompare, parseIdsParam, toggleId } from '../lib/compare'

// Side-by-side product comparison (/compare): the list kept in the browser
// and the ?ids= link.

describe('parseCompare', () => {
  it('keeps valid ids, drops junk and repeats, caps the list', () => {
    expect(parseCompare(JSON.stringify(['prod-1', 'prod-1', 7, 'bad id', '', 'prod-2', 'prod-3', 'prod-4', 'prod-5']))).toEqual(['prod-1', 'prod-2', 'prod-3', 'prod-4'])
  })
  it.each([[null], ['not json'], ['{"a":1}'], ['"prod-1"']])('%j is empty', (raw) => {
    expect(parseCompare(raw)).toEqual([])
  })
})

describe('parseIdsParam', () => {
  it('reads a comma list and drops anything that is not an id', () => {
    expect(parseIdsParam('prod-1,,prod-2,prod-1,x y,%27;drop')).toEqual(['prod-1', 'prod-2'])
  })
  it('caps at COMPARE_MAX and accepts a repeated param', () => {
    expect(parseIdsParam(['a,b', 'c,d,e'])).toHaveLength(COMPARE_MAX)
  })
  it('missing or empty is empty', () => {
    expect(parseIdsParam(undefined)).toEqual([])
    expect(parseIdsParam('')).toEqual([])
  })
  it('rejects an over-long id', () => {
    expect(parseIdsParam('a'.repeat(41))).toEqual([])
  })
})

describe('toggleId', () => {
  it('adds, then removes', () => {
    const added = toggleId(['a'], 'b')
    expect(added).toEqual({ list: ['a', 'b'], full: false })
    expect(toggleId(added.list, 'a')).toEqual({ list: ['b'], full: false })
  })
  it('a full list stays as it is', () => {
    expect(toggleId(['a', 'b', 'c', 'd'], 'e')).toEqual({ list: ['a', 'b', 'c', 'd'], full: true })
  })
  it('removing from a full list still works', () => {
    expect(toggleId(['a', 'b', 'c', 'd'], 'c')).toEqual({ list: ['a', 'b', 'd'], full: false })
  })
})

describe('compareHref', () => {
  it('builds the shareable link from clean ids', () => {
    expect(compareHref(['prod-1', 'prod-2', 'bad id'])).toBe('/compare?ids=prod-1,prod-2')
  })
})

describe('orderOptions', () => {
  it('lists piece, then the pack and case sizes on offer', () => {
    expect(orderOptions({ pack: 12, case: 120 })).toEqual(['Piece', 'Pack of 12', 'Case of 120'])
    expect(orderOptions({ pack: null, case: 48 })).toEqual(['Piece', 'Case of 48'])
    expect(orderOptions({ pack: null, case: null })).toEqual(['Piece'])
  })
})
