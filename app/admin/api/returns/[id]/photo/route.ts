import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { RETURN_PHOTO_BUCKET } from '@/lib/returns'

export const dynamic = 'force-dynamic'

// GET ?n=<index> -> redirect to a 5-minute signed URL for one of a return
// request's photos. Under /admin, so middleware.ts already requires the admin
// role. The bucket is private: this short-lived link is the only way in.
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const n = Number(request.nextUrl.searchParams.get('n') ?? '0')
  const db = getAdminClient()
  const { data: row } = await db.from('return_requests').select('photo_paths').eq('id', id).maybeSingle()
  const path = Number.isInteger(n) && n >= 0 ? row?.photo_paths?.[n] : undefined
  if (!path) return NextResponse.json({ error: 'Photo not found.' }, { status: 404 })
  const { data, error } = await db.storage.from(RETURN_PHOTO_BUCKET).createSignedUrl(path, 300)
  if (error || !data) {
    console.error('[admin/returns photo]', error?.message)
    return NextResponse.json({ error: 'Could not open the photo.' }, { status: 500 })
  }
  return NextResponse.redirect(data.signedUrl)
}
