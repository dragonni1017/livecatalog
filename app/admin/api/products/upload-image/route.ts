import { randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { isCloudinaryConfigured, signParams } from '@/lib/cloudinary'

function isMockMode(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  return !url || url === 'your-supabase-url' || url.includes('placeholder')
}

const ALLOWED_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif']

// POST /admin/api/products/upload-image — mints a Supabase Storage signed
// upload URL rather than accepting the file bytes itself. Product photos run
// several MB (see lib/image.ts) which can exceed Vercel serverless
// functions' request-body cap -- routing the actual upload straight from the
// browser to Supabase Storage (ImageUploadField.tsx uses the returned
// token with the client-side anon-key client) sidesteps that limit entirely.
// Body: { filename: string }
//
// Cloudinary first (2026-12-03): photos uploaded here used to stay in Supabase
// Storage at full size (a 1600px, 283 KB original shown at ~320px), because
// lib/image.ts resizes only Cloudinary URLs and this account doesn't allow
// Cloudinary "fetch" of remote images. When Cloudinary is configured the
// route now signs a browser-direct Cloudinary upload instead, under a fresh
// id it picks itself (uploads/<uuid>), so the signature can't overwrite any
// existing asset. Returns { cloudinary: { uploadUrl, apiKey, timestamp,
// publicId, signature } }. Without Cloudinary it falls back to Supabase as before.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const filename = typeof body.filename === 'string' ? body.filename : ''
    const ext = (filename.split('.').pop() ?? '').toLowerCase()
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      return NextResponse.json({ error: 'Only JPG, PNG, WebP, or GIF images are allowed' }, { status: 400 })
    }

    const path = `${randomUUID()}.${ext}`

    if (isCloudinaryConfigured()) {
      const publicId = `uploads/${randomUUID()}`
      const timestamp = Math.floor(Date.now() / 1000)
      return NextResponse.json({
        cloudinary: {
          uploadUrl: `https://api.cloudinary.com/v1_1/${process.env.CLOUDINARY_CLOUD_NAME}/image/upload`,
          apiKey: process.env.CLOUDINARY_API_KEY,
          timestamp,
          publicId,
          signature: signParams({ public_id: publicId, timestamp }, process.env.CLOUDINARY_API_SECRET!),
        },
      })
    }

    if (isMockMode()) {
      return NextResponse.json({ ok: true, mock: true, path, token: 'mock', publicUrl: `https://example.com/${path}` })
    }

    const { getAdminClient } = await import('@/lib/supabase')
    const db = getAdminClient()

    const { data, error } = await db.storage.from('product-images').createSignedUploadUrl(path)
    if (error) throw error

    const { data: publicUrlData } = db.storage.from('product-images').getPublicUrl(path)

    return NextResponse.json({ path: data.path, token: data.token, publicUrl: publicUrlData.publicUrl })
  } catch (err) {
    console.error('[admin/products/upload-image POST] error:', err)
    return NextResponse.json({ error: 'Failed to prepare upload' }, { status: 500 })
  }
}
