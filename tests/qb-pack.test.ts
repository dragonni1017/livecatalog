import { describe, expect, it } from 'vitest'
import { soldByFromQbDesc } from '@/lib/qb-pack'

describe('soldByFromQbDesc', () => {
  it('reads packs per case as pack-sold', () => {
    expect(soldByFromQbDesc('White Heartfelt Love Floral Paper - 60 pks/cs\n24" x 13" x 6" - 37 lbs')).toBe('pack')
    expect(soldByFromQbDesc("Gift Bow - 20/pk - 150 pk's/cs")).toBe('pack')
  })

  it('leaves piece counts and silence to the default', () => {
    expect(soldByFromQbDesc('Single Colored Roses - 144/cs - 25" x 12" x 13" - 10lbs')).toBeNull()
    expect(soldByFromQbDesc('Foam Bear - 12/pk - 10pk/cs - 120 pcs/cs')).toBeNull()
    expect(soldByFromQbDesc('16bx/cs')).toBeNull()
    expect(soldByFromQbDesc(null)).toBeNull()
  })
})

describe('parsePack pieces per pack', () => {
  it('reads "N/box" like "N/bx" (Green Pen 48/box, 864/cs)', async () => {
    const { parsePack, buildSpec } = await import('@/lib/qb-pack')
    const { pack } = parsePack('Green Pen 48/box 864/cs')
    expect(pack.perPack).toBe(48)
    expect(pack.piecesPerCase).toBe(864)
    expect(parsePack('Glitter Sea Turtle 12/box - 72/cs').pack.perPack).toBe(12)
    expect(buildSpec({ ...pack, perCase: 18, perCaseUnit: 'bx' }).spec).toBe('48/pk 18bx/cs cs.864')
  })
  it('still reads per-case boxes and /pk, /bx as before', async () => {
    const { parsePack } = await import('@/lib/qb-pack')
    expect(parsePack('12/pk - 24pk/cs - 216/cs').pack).toMatchObject({ perPack: 12, perCase: 24, perCaseUnit: 'pk', piecesPerCase: 216 })
    expect(parsePack('24pcs/bx 16bx/cs').pack).toMatchObject({ perPack: 24, perCase: 16, perCaseUnit: 'bx' })
    expect(parsePack('6 boxes/cs').pack).toMatchObject({ perCase: 6, perCaseUnit: 'bx', perPack: null })
  })
})
