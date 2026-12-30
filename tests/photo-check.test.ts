import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { baseSku, checkPhotos, fileNameIssue, hammingHex, judgePhoto, levelOf, measurePhoto, measureUrl, photoBlocks, type PhotoMetrics } from '@/lib/photo-check'

// lib/photo-check.ts (migration 0126). Thresholds from the 2026-12-29 hand
// review of every visible photo; images here are made with sharp, so the
// measuring runs for real, offline.

const good: PhotoMetrics = { width: 512, height: 512, luma: 210, lumaSd: 60, darkPct: 2, borderWhitePct: 92, bmp: false }
const codes = (m: Partial<PhotoMetrics>) => judgePhoto({ ...good, ...m }).map((i) => `${i.code}:${i.level}`)

describe('judgePhoto', () => {
  it('a normal product photo passes', () => {
    expect(judgePhoto(good)).toEqual([])
    expect(levelOf([])).toBe('ok')
  })

  it('holds only what is unusable: tiny, blank, almost all black', () => {
    expect(codes({ width: 200, height: 150 })).toEqual(['tiny:hold'])
    expect(codes({ lumaSd: 1, borderWhitePct: 0 })).toEqual(['blank:hold'])
    expect(codes({ darkPct: 97, borderWhitePct: 0 })).toEqual(['black:hold', 'background:warn'])
    expect(levelOf(judgePhoto({ ...good, width: 100, height: 100 }))).toBe('hold')
  })

  it('flags what works but looks poor: small, non-white background, .bmp', () => {
    expect(codes({ width: 337, height: 288 })).toEqual(['small:warn'])
    // A product on a black backdrop (78% dark) is shown, but listed.
    expect(codes({ darkPct: 78, borderWhitePct: 0 })).toEqual(['background:warn'])
    expect(codes({ borderWhitePct: 49 })).toEqual(['background:warn'])
    expect(codes({ borderWhitePct: 50 })).toEqual([])
    expect(codes({ bmp: true })).toEqual(['bmp:warn'])
    expect(levelOf(judgePhoto({ ...good, bmp: true }))).toBe('warn')
  })
})

describe('fileNameIssue', () => {
  const cl = (file: string) => `https://res.cloudinary.com/x/image/upload/v17/${file}`
  it('a file named for this SKU, another size of it, an extra view, or two SKUs incl. this one: fine', () => {
    expect(fileNameIssue(cl('F287491.png'), 'F287491')).toBeNull()
    expect(fileNameIssue(cl('p273803-46cm.jpg'), 'P273803-60CM')).toBeNull()
    expect(fileNameIssue(cl('B325123-2.jpg'), 'B325123')).toBeNull()
    expect(fileNameIssue(cl('T642153_LW57895.jpg'), 'LW57895')).toBeNull()
    expect(fileNameIssue(cl('T642153_LW57895.jpg'), 'T642153 / LW57895')).toBeNull()
    expect(fileNameIssue(cl('F286606-Purp'), 'F286606-PUR')).toBeNull()
  })

  it("a file named for another product is flagged; non-Cloudinary links aren't judged", () => {
    expect(fileNameIssue(cl('T641166.jpg'), 'T641666')).toEqual({ code: 'filename', level: 'warn', message: expect.stringContaining('"T641166", not T641666') })
    expect(fileNameIssue(cl('IMG_2041.jpg'), 'T641666')?.code).toBe('filename')
    expect(fileNameIssue('https://x.supabase.co/storage/v1/object/public/product-images/2dc5d9f7.jpg', '3D801155')).toBeNull()
  })
})

describe('helpers', () => {
  it('hamming distance, base SKU, the measuring URL', () => {
    expect(hammingHex('ff00', 'ff01')).toBe(1)
    expect(hammingHex('0000000000000000', 'ffffffffffffffff')).toBe(64)
    expect(baseSku('p273803-60cm')).toBe('P273803')
    expect(measureUrl('https://res.cloudinary.com/x/image/upload/v1/A.bmp')).toBe('https://res.cloudinary.com/x/image/upload/w_512,h_512,c_limit,f_png/v1/A.bmp')
    expect(measureUrl('https://example.com/a.jpg')).toBe('https://example.com/a.jpg')
  })
})

// A product on white: a dark square in the middle of a white canvas.
async function productPng(size = 512, bg = '#ffffff', shift = 0) {
  const box = Math.round(size / 2)
  const square = await sharp({ create: { width: box, height: box, channels: 3, background: '#203040' } }).png().toBuffer()
  return sharp({ create: { width: size, height: size, channels: 3, background: bg } })
    .composite([{ input: square, left: Math.round(size / 4) + shift, top: Math.round(size / 4) }]).png().toBuffer()
}
const respond = (body: Buffer | null, status = 200) => async () => new Response(body ? new Uint8Array(body) : null, { status })

describe('measurePhoto', () => {
  it('measures a real image', async () => {
    const m = await measurePhoto('https://h/a.png', respond(await productPng()))
    expect(m.ok).toBe(true)
    if (!m.ok) return
    expect(m.metrics).toMatchObject({ width: 512, height: 512, borderWhitePct: 100, bmp: false })
    expect(judgePhoto(m.metrics)).toEqual([])
  })

  it('a dark backdrop, a missing file, garbage bytes, a server hiccup', async () => {
    const dark = await measurePhoto('https://h/b.png', respond(await productPng(512, '#101010')))
    expect(dark.ok && judgePhoto(dark.metrics).map((i) => i.code)).toEqual(['background'])
    expect(await measurePhoto('https://h/c.png', respond(null, 404))).toMatchObject({ ok: false, issue: { code: 'broken', level: 'hold' } })
    expect(await measurePhoto('https://h/d.png', respond(Buffer.from('not an image')))).toMatchObject({ ok: false, issue: { code: 'unreadable' } })
    await expect(measurePhoto('https://h/e.png', respond(null, 503))).rejects.toThrow('HTTP 503')
  })
})

// A fake photo_checks / products table, enough for checkPhotos.
function fakeDb(opts: { missing?: boolean; products?: { sku: string; image_url: string }[] } = {}) {
  const store = new Map<string, Record<string, unknown>>()
  const from = (table: string) => {
    const f: ((r: Record<string, unknown>) => boolean)[] = []
    let rangeDone = false
    const rows = () => (table === 'products' ? (opts.products ?? []) as Record<string, unknown>[] : [...store.values()])
    const b: Record<string, unknown> = {
      select: () => b, order: () => b, limit: () => b,
      range: (a: number) => { rangeDone = a > 0; return b },
      in: (c: string, v: unknown[]) => { f.push((r) => v.includes(r[c])); return b },
      eq: (c: string, v: unknown) => { f.push((r) => r[c] === v); return b },
      not: (c: string) => { f.push((r) => r[c] != null); return b },
      upsert: async (rs: Record<string, unknown>[]) => { rs.forEach((r) => store.set(r.image_url as string, r)); return { error: null } },
      then: (res: (v: unknown) => void) => res(opts.missing
        ? { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.photo_checks' in the schema cache" } }
        : { data: rangeDone ? [] : rows().filter((r) => f.every((x) => x(r))), error: null }),
    }
    return b
  }
  return { db: { from }, store }
}

describe('checkPhotos', () => {
  it('measures once per URL and stores every key; a second call reads the stored result', async () => {
    const { db, store } = fakeDb()
    let fetches = 0
    const img = await productPng()
    const fetchImpl = async () => { fetches++; return new Response(new Uint8Array(img)) }
    const items = [{ url: 'https://h/a.png', productId: 'p1', sku: 'A1' }, { url: 'https://h/a.png', productId: 'p1', sku: 'A1' }]
    const r = await checkPhotos(db, items, { fetchImpl })
    expect(r.get('https://h/a.png')).toEqual({ level: 'ok', issues: [] })
    expect(fetches).toBe(1)
    expect(Object.keys(store.get('https://h/a.png')!).sort()).toEqual(['border_white', 'checked_at', 'dhash', 'height', 'image_url', 'issues', 'level', 'product_id', 'sku', 'width'])
    await checkPhotos(db, items, { fetchImpl })
    expect(fetches).toBe(1)
  })

  it("the same picture on another product is flagged; another size of the same item isn't", async () => {
    const img = await productPng()
    const fetchImpl = async () => new Response(new Uint8Array(img))
    const { db } = fakeDb({ products: [{ sku: 'B2', image_url: 'https://h/b.png' }, { sku: 'A1-46CM', image_url: 'https://h/a46.png' }] })
    await checkPhotos(db, [{ url: 'https://h/b.png', productId: 'pb', sku: 'B2' }], { fetchImpl })
    const r = await checkPhotos(db, [{ url: 'https://h/a.png', productId: 'pa', sku: 'A1-60CM' }], { fetchImpl })
    expect(r.get('https://h/a.png')).toMatchObject({ level: 'warn', issues: [{ code: 'duplicate', message: expect.stringContaining('B2') }] })

    const { db: db2 } = fakeDb({ products: [{ sku: 'A1-46CM', image_url: 'https://h/a46.png' }] })
    await checkPhotos(db2, [{ url: 'https://h/a46.png', productId: 'p46', sku: 'A1-46CM' }], { fetchImpl })
    const r2 = await checkPhotos(db2, [{ url: 'https://h/a60.png', productId: 'p60', sku: 'A1-60CM' }], { fetchImpl })
    expect(r2.get('https://h/a60.png')?.level).toBe('ok')
  })
})

describe('photoBlocks', () => {
  it('blocks unusable photos and ones that could not be checked; nothing before the migration', async () => {
    const { db } = fakeDb()
    const good = await productPng()
    const fetchImpl = async (u: string) => u.includes('gone') ? new Response(null, { status: 404 }) : u.includes('flaky') ? new Response(null, { status: 502 }) : new Response(new Uint8Array(good))
    const blocked = await photoBlocks(db, [
      { id: 'ok', sku: 'OK1', image_url: 'https://h/ok.png' },
      { id: 'gone', sku: 'G1', image_url: 'https://h/gone.png' },
      { id: 'flaky', sku: 'F1', image_url: 'https://h/flaky.png' },
    ], fetchImpl)
    expect([...blocked.keys()].sort()).toEqual(['flaky', 'gone'])
    expect(blocked.get('gone')).toMatch(/Doesn't load/)
    expect(blocked.get('flaky')).toMatch(/tried again/)

    const before = await photoBlocks(fakeDb({ missing: true }).db, [{ id: 'gone', sku: 'G1', image_url: 'https://h/gone.png' }], fetchImpl)
    expect(before.size).toBe(0)
  })
})
