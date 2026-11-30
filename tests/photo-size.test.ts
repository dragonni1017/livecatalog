import { afterEach, describe, expect, it } from 'vitest'
import { fetchCloudinaryPhotoSizes, isPhotoTooSmall, photoPublicId } from '../lib/photo-size'

describe('photoPublicId', () => {
  const c = 'demo'
  it('reads ids with and without version and extension', () => {
    expect(photoPublicId('https://res.cloudinary.com/demo/image/upload/F287734', c)).toBe('F287734')
    expect(photoPublicId('https://res.cloudinary.com/demo/image/upload/v1796065072/P273810-60cm.jpg', c)).toBe('P273810-60cm')
    expect(photoPublicId('https://res.cloudinary.com/demo/image/upload/v1/P273836-46CM.png', c)).toBe('P273836-46CM')
  })
  it('rejects other clouds, transformed URLs and empty values', () => {
    expect(photoPublicId('https://res.cloudinary.com/other/image/upload/F1', c)).toBeNull()
    expect(photoPublicId('https://res.cloudinary.com/demo/image/upload/w_400,c_limit/F1', c)).toBeNull()
    expect(photoPublicId(null, c)).toBeNull()
  })
})

describe('isPhotoTooSmall', () => {
  it('flags on the longer side under 400px', () => {
    expect(isPhotoTooSmall({ width: 45, height: 60 })).toBe(true) // D701098 before 2026-11-30
    expect(isPhotoTooSmall({ width: 293, height: 349 })).toBe(true)
    expect(isPhotoTooSmall({ width: 400, height: 120 })).toBe(false)
    expect(isPhotoTooSmall({ width: 3840, height: 2160 })).toBe(false)
  })
})

describe('fetchCloudinaryPhotoSizes', () => {
  const env = { ...process.env }
  afterEach(() => { process.env = { ...env } })

  it('returns null when Cloudinary is not configured', async () => {
    delete process.env.CLOUDINARY_CLOUD_NAME
    expect(await fetchCloudinaryPhotoSizes(async () => { throw new Error('should not fetch') })).toBeNull()
  })

  it('follows next_cursor across pages', async () => {
    Object.assign(process.env, { CLOUDINARY_CLOUD_NAME: 'demo', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's' })
    const seen: string[] = []
    const fake = async (url: string) => {
      seen.push(url)
      const second = url.includes('next_cursor=abc')
      return new Response(JSON.stringify(second
        ? { resources: [{ public_id: 'B', width: 45, height: 60 }] }
        : { resources: [{ public_id: 'A', width: 800, height: 800 }], next_cursor: 'abc' }))
    }
    const sizes = await fetchCloudinaryPhotoSizes(fake)
    expect(seen).toHaveLength(2)
    expect(sizes?.get('A')).toEqual({ width: 800, height: 800 })
    expect(sizes?.get('B')).toEqual({ width: 45, height: 60 })
  })

  it('returns null when the API refuses', async () => {
    Object.assign(process.env, { CLOUDINARY_CLOUD_NAME: 'demo', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's' })
    expect(await fetchCloudinaryPhotoSizes(async () => new Response('no', { status: 401 }))).toBeNull()
  })
})
