import { describe, expect, it } from 'vitest'
import { buildVocabulary, closestWord, searchVariants, searchWords, typoDistance, wordOrFilter } from '../lib/search-terms'
import { forgiveSearch } from '../lib/search-forgive'

// Typo-forgiving storefront search: cleaned words, sizes, swapped letters,
// and results for a corrected or shortened search when the typed one finds
// nothing. Cases are real empty searches from 2026-11-11 to 12-10.

describe('searchWords cleaning', () => {
  it('drops a pasted label and stray punctuation, keeps SKUs, decimals and "&"', () => {
    expect(searchWords('sku: s121033')).toEqual(['s121033'])
    expect(searchWords('item no: p273811-60cm')).toEqual(['p273811-60cm'])
    expect(searchWords('0 products for “737879106143”')).toEqual(['737879106143'])
    expect(searchWords('weighted p;')).toEqual(['weighted', 'p'])
    expect(searchWords('fan.')).toEqual(['fan'])
    expect(searchWords('boba \\')).toEqual(['boba'])
    expect(searchWords('[p')).toEqual(['p'])
    expect(searchWords('l&y 4.4 p273797-3 12/pk')).toEqual(['l&y', '4.4', 'p273797-3', '12/pk'])
  })

  it('joins a number and its unit into one size word', () => {
    expect(searchWords('cute cat plush 11"')).toEqual(['cute', 'cat', 'plush', '11in'])
    expect(searchWords('8 inch vase')).toEqual(['8in', 'vase'])
    expect(searchWords('8-inch 8inch 8in 2.5 inch')).toEqual(['8in', '8in', '8in', '2.5in'])
    expect(searchWords('40 oz tumbler')).toEqual(['40oz', 'tumbler'])
    expect(searchWords('100 yard ribbon 6 ft 24cm')).toEqual(['100yd', 'ribbon', '6ft', '24cm'])
    // A number with no unit stays a number.
    expect(searchWords('3 pack')).toEqual(['3', 'pack'])
  })
})

describe('size forms', () => {
  it('finds every way a size is written', () => {
    expect(searchVariants('11in')).toEqual(['11"', '11in', '11 in', '11-in'])
    expect(searchVariants('40oz')).toEqual(['40oz', '40 oz'])
    expect(searchVariants('100yd')).toEqual(['100yd', '100 yd', '100yard', '100 yard'])
  })

  it('quotes a value with a double quote for PostgREST', () => {
    const f = wordOrFilter('11in', ['name'])
    expect(f).toContain('name.ilike."%11\\"%"')
    expect(f).toContain('name.ilike.%11in%')
    expect(f).toContain('name.ilike.%11 in%')
  })
})

describe('swapped letters', () => {
  it('count as one edit', () => {
    expect(typoDistance('hoilday', 'holiday')).toBe(1)
    expect(typoDistance('stitck', 'stick')).toBe(1)
    expect(typoDistance('abc', 'abc')).toBe(0)
    expect(typoDistance('abcdef', 'a')).toBe(3)
  })

  it('"Did you mean" now catches them; the old first-letter and length rules still hold', () => {
    const vocab = buildVocabulary(['Holiday Ribbon', 'Squishy Toy', 'Blue Glue'])
    expect(closestWord('hoilday', vocab)).toBe('holiday')
    expect(closestWord('glue', vocab)).toBeNull()
    expect(closestWord('olliday', vocab)).toBeNull()
  })
})

describe('forgiveSearch', () => {
  const catalog = ['Weighted Bunny Plush', 'Squishy Peach Toy', 'Holiday Ribbon 2"', 'Glitter Flowers']
  const vocab = buildVocabulary(catalog)
  const finds = async (q: string) => {
    const words = searchWords(q)
    return catalog.some((n) => words.every((w) => searchVariants(w).some((v) => n.toLowerCase().includes(v))))
  }

  it('corrects a typo when the corrected search finds something', async () => {
    expect(await forgiveSearch('gliter flowers', vocab, undefined, finds)).toEqual({ q: 'glitter flowers', kind: 'corrected', dropped: [] })
  })

  it('drops a word that finds nothing on its own', async () => {
    expect(await forgiveSearch('weighted goose', vocab, undefined, finds)).toEqual({ q: 'weighted', kind: 'relaxed', dropped: ['goose'] })
    expect(await forgiveSearch('weighted plsuh goose', vocab, undefined, finds)).toMatchObject({ q: 'weighted plush', kind: 'relaxed', dropped: ['goose'] })
  })

  it('never drops a code or size, never keeps only a number or a letter, gives up otherwise', async () => {
    expect(await forgiveSearch('p273838 ribbon', vocab, undefined, finds)).toBeNull()
    expect(await forgiveSearch('2in zebra', vocab, undefined, finds)).toBeNull()
    expect(await forgiveSearch('a zebra', vocab, undefined, finds)).toBeNull()
    expect(await forgiveSearch('zebra', vocab, undefined, finds)).toBeNull()
    expect(await forgiveSearch('', vocab, undefined, finds)).toBeNull()
  })
})

describe('forgiveSearch: every word finds something, never together (2026-12-23)', () => {
  const catalog = ['Christmas Bun Squishy', 'Christmas Bow', 'Christmas Tree Ribbon', 'Cat Ear Headband', 'Bunny Headband', 'Shark Plush', 'Sun Hat', 'Beach Hat', 'Double Zipper Wallet', 'Clear Tape']
  const vocab = buildVocabulary(catalog)
  const match = (q: string) => { const words = searchWords(q); return catalog.filter((n) => words.every((w) => searchVariants(w).some((v) => n.toLowerCase().includes(v)))) }
  const finds = async (q: string) => match(q).length > 0
  const counts = async (q: string) => match(q).length

  it('keeps the narrowest word: the headbands, not every Christmas item', async () => {
    expect(await forgiveSearch('christmas headband', vocab, undefined, finds, counts)).toEqual({ q: 'headband', kind: 'relaxed', dropped: ['christmas'] })
    expect(await forgiveSearch('shark hat', vocab, undefined, finds, counts)).toEqual({ q: 'shark', kind: 'relaxed', dropped: ['hat'] })
  })
  it('three words: drops one word before falling back to one', async () => {
    expect(await forgiveSearch('christmas tree headband', vocab, undefined, finds, counts)).toEqual({ q: 'christmas tree', kind: 'relaxed', dropped: ['headband'] })
  })
  it('without counts the last word wins; never drops a code or size', async () => {
    expect(await forgiveSearch('double tape', vocab, undefined, finds)).toEqual({ q: 'tape', kind: 'relaxed', dropped: ['double'] })
    expect(await forgiveSearch('shark 11in', vocab, undefined, finds, counts)).toBeNull()
  })
})

describe('phone-typed inches', () => {
  it('reads 11” as inches, but not a quoted barcode', () => {
    expect(searchWords('plush 11”')).toEqual(['plush', '11in'])
    expect(searchWords('“737879106143”')).toEqual(['737879106143'])
  })
})
