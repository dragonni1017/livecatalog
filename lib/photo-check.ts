// Automatic photo quality check (migration 0126, photo_checks). Each photo URL
// is measured once: a product waiting for a photo isn't shown while its photo
// is unusable ('hold'), and photos that work but look poor are listed on
// /admin/catalog-health ('warn').
//
// Thresholds come from the hand review of all 2,491 visible photos on
// 2026-12-29 (data/photo-review-2026-12-29.xlsx, not in git):
//   - border white: 250 random catalog photos were all at or above ~80%; the
//     23 dark/coloured-background photos were nearly all under 10%, half the
//     room/table snapshots under 30%. Under 50% = "background isn't white".
//   - the 13 soft phone snapshots were all .bmp files.
// What numbers can't catch: a wrong product, and black patches left by a bad
// background removal (those scored like good photos). A person still has to
// look; the catalog-health card says so.

import { chunks, readAll } from '@/lib/read-all'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }
type Fetch = (input: string, init?: RequestInit) => Promise<Response>

export type PhotoLevel = 'ok' | 'warn' | 'hold'
export type PhotoIssueCode = 'broken' | 'unreadable' | 'tiny' | 'blank' | 'black' | 'small' | 'background' | 'bmp' | 'duplicate' | 'filename'
export interface PhotoIssue { code: PhotoIssueCode; level: Exclude<PhotoLevel, 'ok'>; message: string }

export interface PhotoMetrics {
  /** Size as delivered at up to 512px: under 512 means the original is that small. */
  width: number
  height: number
  /** Mean brightness 0-255 and its spread. */
  luma: number
  lumaSd: number
  /** % of pixels near black. */
  darkPct: number
  /** % of the outer 5% edge that is white. */
  borderWhitePct: number
  bmp: boolean
}

export const PHOTO_LIMITS = {
  tinyPx: 250,
  smallPx: 400,
  blankSd: 4,
  blackPct: 95,
  borderWhitePct: 50,
  /** Same picture: dHash within this many bits, then confirmed pixel by pixel. */
  dupBits: 3,
  dupMad: 2.5,
}

/** What's wrong with a measured photo, worst first. */
export function judgePhoto(m: PhotoMetrics): PhotoIssue[] {
  const out: PhotoIssue[] = []
  const side = Math.max(m.width, m.height)
  if (side < PHOTO_LIMITS.tinyPx) out.push({ code: 'tiny', level: 'hold', message: `Tiny (${m.width}x${m.height}): too small to show.` })
  if (m.lumaSd < PHOTO_LIMITS.blankSd) out.push({ code: 'blank', level: 'hold', message: 'Blank: one flat colour, no product in it.' })
  else if (m.darkPct >= PHOTO_LIMITS.blackPct) out.push({ code: 'black', level: 'hold', message: 'Almost all black.' })
  if (side >= PHOTO_LIMITS.tinyPx && side < PHOTO_LIMITS.smallPx) out.push({ code: 'small', level: 'warn', message: `Small (${m.width}x${m.height}): blurry when enlarged.` })
  if (m.borderWhitePct < PHOTO_LIMITS.borderWhitePct && m.lumaSd >= PHOTO_LIMITS.blankSd) {
    out.push({ code: 'background', level: 'warn', message: `Background isn't white (${m.borderWhitePct}% of the edge): a dark or coloured backdrop, or a room/table snapshot.` })
  }
  if (m.bmp) out.push({ code: 'bmp', level: 'warn', message: 'A .bmp phone snapshot: these have all been soft. Reshoot or upload a JPG.' })
  return out
}

export function levelOf(issues: PhotoIssue[]): PhotoLevel {
  return issues.some((i) => i.level === 'hold') ? 'hold' : issues.length ? 'warn' : 'ok'
}

export function hammingHex(a: string, b: string): number {
  let x = BigInt('0x' + a) ^ BigInt('0x' + b)
  let n = 0
  while (x) { n += Number(x & BigInt(1)); x >>= BigInt(1) }
  return n
}

/** "P273803-60cm" -> "P273803": sizes of one item may share a photo (memory: reuse-size-variant-photo). */
export function baseSku(sku: string): string {
  return sku.trim().toUpperCase().split('-')[0]
}

/** The 512px PNG Cloudinary makes of any upload (PNG so .bmp and .webp decode too). Other hosts: as is. */
/**
 * A Cloudinary photo whose file is named for another product: uploads are
 * named by SKU (receiving convention), so "T641166.jpg" on T641666 is a
 * mix-up. Another size of the same item (same base SKU) is fine, and so is a
 * file named for two codes when one is this product's (SKU "T642153 /
 * LW57895", file "T642153_LW57895"). 2,892 of 2,906 photos matched exactly
 * on 2026-12-30, none were wrong.
 */
export function fileNameIssue(url: string, sku: string): PhotoIssue | null {
  if (!url.includes('res.cloudinary.com') || !sku.trim()) return null
  const last = url.split('?')[0].split('/').pop() ?? ''
  let name: string
  try { name = decodeURIComponent(last) } catch { name = last }
  name = name.replace(/\.[a-z0-9]+$/i, '').trim().toUpperCase()
  if (!name) return null
  const parts = (s: string) => s.split(/[_\s/]+/).filter(Boolean).map(baseSku)
  const want = new Set(parts(sku))
  if (parts(name).some((p) => want.has(p))) return null
  return { code: 'filename', level: 'warn', message: `File is named "${name}", not ${sku.trim().toUpperCase()}: check it's this product's photo.` }
}

export function measureUrl(url: string): string {
  return url.includes('/image/upload/') ? url.replace('/image/upload/', '/image/upload/w_512,h_512,c_limit,f_png/') : url
}

/** A network or server hiccup: not stored, tried again on the next call. */
export class PhotoCheckRetry extends Error {}

export type Measured =
  | { ok: true; metrics: PhotoMetrics; dhash: string; grey48: Uint8Array }
  | { ok: false; issue: PhotoIssue }

export async function measurePhoto(url: string, fetchImpl: Fetch = fetch): Promise<Measured> {
  let res: Response
  try {
    res = await fetchImpl(measureUrl(url), { signal: AbortSignal.timeout(20_000) })
  } catch (e) {
    throw new PhotoCheckRetry(`could not fetch: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (res.status >= 500 || res.status === 429) throw new PhotoCheckRetry(`HTTP ${res.status}`)
  if (!res.ok) return { ok: false, issue: { code: 'broken', level: 'hold', message: `Doesn't load (HTTP ${res.status}).` } }
  const buf = Buffer.from(await res.arrayBuffer())
  // Next's optional dependency, installed on Vercel. Missing: the check is
  // skipped (products released as before), never a release that stops.
  let sharp: (typeof import('sharp'))['default']
  try { sharp = (await import('sharp')).default } catch (e) {
    throw new PhotoChecksUnavailable(`image library not available: ${e instanceof Error ? e.message : String(e)}`)
  }
  try {
    const flat = () => sharp(buf).flatten({ background: '#ffffff' })
    const meta = await sharp(buf).metadata()
    const { data, info } = await flat().resize(256, 256, { fit: 'inside', withoutEnlargement: true }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const w = info.width, h = info.height, ch = info.channels
    const ring = Math.max(2, Math.round(Math.min(w, h) * 0.05))
    let sum = 0, sq = 0, dark = 0, edge = 0, edgeWhite = 0
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * ch
      const r = data[i], g = data[i + 1] ?? r, b = data[i + 2] ?? r
      const l = 0.299 * r + 0.587 * g + 0.114 * b
      sum += l; sq += l * l
      if (l < 25) dark++
      if (x < ring || x >= w - ring || y < ring || y >= h - ring) { edge++; if (Math.min(r, g, b) > 235) edgeWhite++ }
    }
    const n = w * h
    const luma = sum / n
    const d = await flat().greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer()
    let bits = ''
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += d[y * 9 + x] > d[y * 9 + x + 1] ? '1' : '0'
    const grey48 = new Uint8Array(await flat().greyscale().resize(48, 48, { fit: 'fill' }).raw().toBuffer())
    return {
      ok: true,
      metrics: {
        width: meta.width ?? w, height: meta.height ?? h,
        luma: Math.round(luma), lumaSd: Math.round(Math.sqrt(Math.max(0, sq / n - luma * luma)) * 10) / 10,
        darkPct: Math.round((1000 * dark) / n) / 10,
        borderWhitePct: Math.round((100 * edgeWhite) / edge),
        bmp: /\.bmp($|\?)/i.test(url),
      },
      dhash: BigInt('0b' + bits).toString(16).padStart(16, '0'),
      grey48,
    }
  } catch {
    return { ok: false, issue: { code: 'unreadable', level: 'hold', message: "Can't be read as an image." } }
  }
}

export function meanAbsDiff(a: Uint8Array, b: Uint8Array): number {
  let s = 0
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i])
  return s / a.length
}

export const isMissingPhotoChecks = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === 'PGRST205' || e.code === '42P01' || (/photo_checks/.test(e.message ?? '') && /schema cache|does not exist/.test(e.message ?? '')))

/** The migration isn't applied: checks are skipped and products released as before. */
export class PhotoChecksUnavailable extends Error {}

export interface PhotoToCheck { url: string; productId: string; sku: string }
export interface PhotoResult { level: PhotoLevel; issues: PhotoIssue[] }

/**
 * The check for each photo: stored results as they are, the rest measured and
 * stored. A photo that couldn't be fetched just now is left out of the result
 * (not stored) so the next call tries again.
 */
export async function checkPhotos(db: Db, items: PhotoToCheck[], opts: { fetchImpl?: Fetch; concurrency?: number } = {}): Promise<Map<string, PhotoResult>> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const out = new Map<string, PhotoResult>()
  const urls = [...new Set(items.map((i) => i.url.trim()).filter(Boolean))]
  if (!urls.length) return out
  for (const part of chunks(urls, 50)) {
    const { data, error } = await db.from('photo_checks').select('image_url, level, issues').in('image_url', part)
    if (isMissingPhotoChecks(error)) throw new PhotoChecksUnavailable('migration 0126 not applied')
    if (error) throw new Error(`photo check lookup failed: ${error.message}`)
    for (const r of (data ?? []) as { image_url: string; level: PhotoLevel; issues: PhotoIssue[] }[]) out.set(r.image_url, { level: r.level, issues: r.issues ?? [] })
  }
  const todo = items.filter((i, k) => i.url.trim() && !out.has(i.url.trim()) && items.findIndex((j) => j.url.trim() === i.url.trim()) === k)
  if (!todo.length) return out

  // Every stored fingerprint, for "same picture as another product".
  const known = await readAll<{ image_url: string; dhash: string | null; sku: string; product_id: string | null }>((a, b) =>
    db.from('photo_checks').select('image_url, dhash, sku, product_id').not('dhash', 'is', null).order('image_url').range(a, b))

  const rows: Record<string, unknown>[] = []
  let next = 0
  const worker = async () => {
    while (next < todo.length) {
      const item = todo[next++]
      const url = item.url.trim()
      let m: Measured
      try { m = await measurePhoto(url, fetchImpl) } catch (e) {
        if (e instanceof PhotoCheckRetry) continue
        throw e
      }
      const issues = m.ok ? judgePhoto(m.metrics) : [m.issue]
      const misnamed = fileNameIssue(url, item.sku)
      if (misnamed) issues.push(misnamed)
      if (m.ok) {
        const dup = await findSamePicture(db, item, m, known, fetchImpl)
        if (dup) issues.push({ code: 'duplicate', level: 'warn', message: `Same picture as ${dup}: check it's the right product.` })
        known.push({ image_url: url, dhash: m.dhash, sku: item.sku, product_id: item.productId })
      }
      const result: PhotoResult = { level: levelOf(issues), issues }
      out.set(url, result)
      // Every row carries every key (CLAUDE.md, bulk upserts).
      rows.push({
        image_url: url, product_id: item.productId, sku: item.sku, level: result.level, issues,
        width: m.ok ? m.metrics.width : null, height: m.ok ? m.metrics.height : null,
        border_white: m.ok ? m.metrics.borderWhitePct : null, dhash: m.ok ? m.dhash : null,
        checked_at: new Date().toISOString(),
      })
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 4, todo.length) }, worker))
  for (const part of chunks(rows, 200)) {
    const { error } = await db.from('photo_checks').upsert(part, { onConflict: 'image_url' })
    if (error) throw new Error(`photo check save failed: ${error.message}`)
  }
  return out
}

/** The SKU of another product (not another size of this one) whose photo is this same picture. */
async function findSamePicture(
  db: Db, item: PhotoToCheck, m: Extract<Measured, { ok: true }>,
  known: { image_url: string; dhash: string | null; sku: string; product_id: string | null }[], fetchImpl: Fetch,
): Promise<string | null> {
  const mine = baseSku(item.sku)
  const near = known.filter((k) => k.dhash && k.image_url !== item.url.trim() && k.product_id !== item.productId
    && baseSku(k.sku) !== mine && hammingHex(k.dhash, m.dhash) <= PHOTO_LIMITS.dupBits)
  for (const k of near.slice(0, 5)) {
    // White backgrounds make different products' hashes close: confirm on pixels.
    let other: Measured
    try { other = await measurePhoto(k.image_url, fetchImpl) } catch { continue }
    if (!other.ok || meanAbsDiff(other.grey48, m.grey48) >= PHOTO_LIMITS.dupMad) continue
    // Still that product's photo?
    const { data } = await db.from('products').select('sku').eq('image_url', k.image_url).limit(1)
    const sku = (data as { sku: string }[] | null)?.[0]?.sku
    if (sku && baseSku(sku) !== mine) return sku
  }
  return null
}

/**
 * For lib/photo-release.ts: the products whose photo must keep them hidden,
 * with the reason. A photo that couldn't be checked just now also keeps its
 * product hidden until the next try. Before migration 0126: nothing blocked.
 */
export async function photoBlocks(db: Db, products: { id: string; sku: string; image_url: string }[], fetchImpl?: Fetch): Promise<Map<string, string>> {
  const blocked = new Map<string, string>()
  if (!products.length) return blocked
  let results: Map<string, PhotoResult>
  try {
    results = await checkPhotos(db, products.map((p) => ({ url: p.image_url, productId: p.id, sku: p.sku })), { fetchImpl })
  } catch (e) {
    if (e instanceof PhotoChecksUnavailable) return blocked
    throw e
  }
  for (const p of products) {
    const r = results.get(p.image_url.trim())
    if (!r) blocked.set(p.id, "the photo couldn't be checked just now; tried again on the next sync")
    else if (r.level === 'hold') blocked.set(p.id, r.issues.filter((i) => i.level === 'hold').map((i) => i.message).join(' '))
  }
  return blocked
}

/**
 * The daily sync's sweep: main photos of visible and waiting products that
 * have no check yet (a photo set any way: screen, script, Erply), up to
 * `limit` per run. Before migration 0126: skipped.
 */
export async function checkNewPhotos(db: Db, opts: { limit?: number; fetchImpl?: Fetch } = {}): Promise<{ checked: number; hold: number; warn: number; remaining: number } | { skipped: string }> {
  const { error: probe } = await db.from('photo_checks').select('image_url').limit(1)
  if (isMissingPhotoChecks(probe)) return { skipped: 'migration 0126 not applied' }
  if (probe) throw new Error(probe.message)
  const [prods, done] = await Promise.all([
    readAll<{ id: string; sku: string; image_url: string | null }>((a, b) =>
      db.from('products').select('id, sku, image_url').eq('is_active', true).not('image_url', 'is', null).order('id').range(a, b)),
    readAll<{ image_url: string }>((a, b) => db.from('photo_checks').select('image_url').order('image_url').range(a, b)),
  ])
  const seen = new Set(done.map((d) => d.image_url))
  const todo = prods.filter((p) => p.image_url?.trim() && !seen.has(p.image_url.trim()))
  const batch = todo.slice(0, opts.limit ?? 150)
  let results: Map<string, PhotoResult>
  try {
    results = await checkPhotos(db, batch.map((p) => ({ url: p.image_url!, productId: p.id, sku: p.sku })), { fetchImpl: opts.fetchImpl })
  } catch (e) {
    if (e instanceof PhotoChecksUnavailable) return { skipped: e.message }
    throw e
  }
  const levels = [...results.values()]
  return { checked: results.size, hold: levels.filter((r) => r.level === 'hold').length, warn: levels.filter((r) => r.level === 'warn').length, remaining: todo.length - results.size }
}
