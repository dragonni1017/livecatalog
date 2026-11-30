/**
 * Photo sizes, for the Cleanup page's "Photo too small" tab.
 *
 * Product photos are shown up to 800px wide (lib/image.ts). A stored original
 * much smaller than that is stretched into a blur, and its label text into
 * black blocks: 22 catalog photos were 33-106px thumbnails until 2026-11-30
 * (D701098's was 45x60). The database doesn't store image dimensions, so they
 * come from Cloudinary's Admin API, which lists width/height for every upload
 * in pages of up to 500.
 */

/** Below this on the LONGER side a photo is flagged (the 2026-11-30 scan's cut-off). */
export const MIN_PHOTO_PX = 400

export interface PhotoSize {
  width: number
  height: number
}

export function isPhotoTooSmall(size: PhotoSize, min = MIN_PHOTO_PX): boolean {
  return Math.max(size.width, size.height) < min
}

/**
 * The public id in a stored Cloudinary delivery URL on this cloud, with or
 * without a version segment and file extension:
 *   .../image/upload/F287734              -> F287734
 *   .../image/upload/v123/P273810-60cm.jpg -> P273810-60cm
 * null for other hosts or a URL that carries a transformation segment.
 */
export function photoPublicId(url: string | null | undefined, cloudName: string): string | null {
  if (!url) return null
  const prefix = `https://res.cloudinary.com/${cloudName}/image/upload/`
  if (!url.startsWith(prefix)) return null
  const m = /^(?:v\d+\/)?([^/?#]+?)(?:\.[a-z0-9]{2,5})?$/i.exec(url.slice(prefix.length))
  if (!m) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return null
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/**
 * Every uploaded image's size, keyed by public id. null when Cloudinary isn't
 * configured here or the API refuses (the tab then says so instead of
 * claiming nothing is too small).
 */
export async function fetchCloudinaryPhotoSizes(fetchImpl: Fetch = fetch): Promise<Map<string, PhotoSize> | null> {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME
  const key = process.env.CLOUDINARY_API_KEY
  const secret = process.env.CLOUDINARY_API_SECRET
  if (!cloud || !key || !secret) return null
  const auth = 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64')
  const sizes = new Map<string, PhotoSize>()
  let cursor: string | undefined
  // 50 pages x 500 = 25,000 images: far above the catalog, a guard against a loop.
  for (let page = 0; page < 50; page++) {
    const qs = new URLSearchParams({ max_results: '500' })
    if (cursor) qs.set('next_cursor', cursor)
    const res = await fetchImpl(`https://api.cloudinary.com/v1_1/${cloud}/resources/image/upload?${qs}`, {
      headers: { Authorization: auth },
      cache: 'no-store',
    })
    if (!res.ok) return null
    const body = (await res.json()) as { resources?: { public_id: string; width: number; height: number }[]; next_cursor?: string }
    for (const r of body.resources ?? []) sizes.set(r.public_id, { width: r.width, height: r.height })
    cursor = body.next_cursor
    if (!cursor) break
  }
  return sizes
}
