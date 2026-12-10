import { describe, expect, it } from 'vitest'
import { nameWords, rankAlternatives, rankRelated, sizeKey } from '@/lib/related-products'

const p = (id: string, name: string, stock = 10, image: string | null = 'https://x/y.jpg') => ({ id, name, stock_qty: stock, image_url: image })

describe('nameWords', () => {
  it('drops the pack spec, sizes, short and common words, and simple plurals', () => {
    expect([...nameWords('Brown Bears Plush with Bow 12" - 12/pk 10bx/cs cs.120')].sort()).toEqual(['bear', 'bow', 'brown', 'plush'])
    expect([...nameWords('Assorted Mini Color Set')]).toEqual([])
  })
})

describe('rankRelated', () => {
  const me = p('me', 'Brown Bear Plush 12" - 12/pk 10bx/cs cs.120')
  it('puts similar names first, then in stock, then with a photo; never the product itself', () => {
    const out = rankRelated(me, [
      p('me', me.name),
      p('a', 'Axolotl Plush', 0, null),
      p('b', 'Brown Bear Keychain Plush', 0),
      p('c', 'Panda Plush', 5),
      p('d', 'Bear Plush Pink', 5),
      p('e', 'Dinosaur Plush', 5, null),
    ])
    expect(out.map((x) => x.id)).toEqual(['d', 'b', 'c', 'e', 'a'])
  })
  it('returns at most n, and is stable for a product but varies between products', () => {
    const pool = Array.from({ length: 30 }, (_, i) => p(`x${i}`, `Thing ${i}`))
    const a1 = rankRelated(p('A', 'Widget'), pool).map((x) => x.id)
    const a2 = rankRelated(p('A', 'Widget'), pool).map((x) => x.id)
    const b = rankRelated(p('B', 'Widget'), pool).map((x) => x.id)
    expect(a1).toHaveLength(6)
    expect(a1).toEqual(a2)
    expect(b).not.toEqual(a1)
  })
})

describe('sizeKey', () => {
  it('one spelling per unit, pack spec ignored', () => {
    expect(sizeKey('3D Printed Chinese Dragon 12" - 12/pk 36bx/cs cs.432')).toBe('12in')
    expect(sizeKey('Crown 5inch - 12/pk 10bx/cs cs.120')).toBe('5in')
    expect(sizeKey('Graduation Doll Plush 16in - 12/pk 4bx/cs cs.48')).toBe('16in')
    expect(sizeKey('Green Theme Bling Tumbler 40oz - 1/pk 20bx/cs cs.20')).toBe('40oz')
    expect(sizeKey('Gift Bag w/ long Handle 24cm - 10/pk 24bx/cs cs.240')).toBe('24cm')
    expect(sizeKey('Bunny Plush - 12/pk 4bx/cs cs.48')).toBeNull()
  })
})

describe('rankAlternatives', () => {
  const sold = { id: 'p0', name: 'Pink Bunny Plush 12" - 12/pk', stock_qty: 0, image_url: null }
  const c = (id: string, name: string, stock = 5, img: string | null = 'x.jpg') => ({ id, name, stock_qty: stock, image_url: img })

  it('in stock only, by shared words, then same size, then photo; unrelated left out', () => {
    const r = rankAlternatives(sold, [
      c('a', 'Blue Bunny Plush 8" - 12/pk'),
      c('b', 'Pink Bunny Plush 8" - 12/pk', 0),
      c('c', 'Dragon 12" - 12/pk'),
      c('d', 'White Bunny Plush 12" - 12/pk'),
      c('e', 'Coffee Mug - 1/pk'),
      c('f', 'Bunny Plush Keychain - 12/pk', 5, null),
      c('p0', 'Pink Bunny Plush 12" - 12/pk'),
    ])
    expect(r.map((x) => x.id)).toEqual(['d', 'a', 'f', 'c'])
  })

  it('at most n, empty when nothing is close', () => {
    expect(rankAlternatives(sold, [c('a', 'Bunny Plush'), c('b', 'Bunny Plush 2'), c('d', 'Bunny Plush 3')], 2)).toHaveLength(2)
    expect(rankAlternatives(sold, [c('e', 'Coffee Mug')])).toEqual([])
  })
})
