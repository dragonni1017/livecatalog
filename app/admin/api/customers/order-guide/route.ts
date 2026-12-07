import { NextRequest } from 'next/server'
import { getActorEmail } from '@/lib/auth-server'
import { hasProfile, staffGuideGet, staffGuidePut } from '@/lib/order-guide-staff'

export const dynamic = 'force-dynamic'

// An admin viewing / editing a customer's order guide (migration 0100). Under
// /admin, so middleware.ts already requires the admin role. Only for emails
// that have a customer profile (the link comes from /admin/customers).
export const GET = (request: NextRequest) => staffGuideGet(request, hasProfile)
export async function PUT(request: NextRequest) {
  return staffGuidePut(request, hasProfile, await getActorEmail())
}
