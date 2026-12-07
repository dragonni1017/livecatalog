import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { listSaved, SavedOrdersUnavailableError } from '@/lib/saved-orders-db'
import { NO_STORE, savedUnavailable } from '@/lib/saved-orders-http'

export const dynamic = 'force-dynamic'

// Every owner's saved orders (migration 0102), for /admin/saved-orders. Under
// /admin, so middleware.ts already requires the admin role.
//   GET ?role=customer|rep|admin&q=text&submitted=1 -> { orders }
export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams
  const r = sp.get('role')
  const role = r === 'customer' || r === 'rep' || r === 'admin' ? r : undefined
  try {
    const orders = await listSaved(getAdminClient(), null, {
      role,
      q: sp.get('q')?.slice(0, 100) ?? undefined,
      includeSubmitted: sp.get('submitted') === '1',
      limit: 500,
    })
    return NextResponse.json({ orders }, { headers: NO_STORE })
  } catch (err) {
    if (err instanceof SavedOrdersUnavailableError) return savedUnavailable()
    console.error('[admin/saved-orders GET]', err)
    return NextResponse.json({ error: 'Could not load saved orders.' }, { status: 500 })
  }
}
