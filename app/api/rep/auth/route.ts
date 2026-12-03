import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { verifyTotp } from '@/lib/totp'
import { TWO_FACTOR_COOKIE, twoFactorCookieOptions, twoFactorToken } from '@/lib/two-factor-gate'
import { TIER_COOKIE } from '@/lib/rep-tier-shared'

function makeSupabase(cookieStore: Awaited<ReturnType<typeof cookies>>) {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() { return cookieStore.getAll() },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options)
          )
        },
      },
    }
  )
}

// POST /api/rep/auth — handle login
export async function POST(request: NextRequest) {
  const contentType = request.headers.get('content-type') ?? ''
  let email = ''
  let password = ''
  let totp = ''

  if (contentType.includes('application/json')) {
    const body = await request.json()
    email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    password = typeof body.password === 'string' ? body.password : ''
    totp = typeof body.totp === 'string' ? body.totp.trim() : ''
  } else {
    const formData = await request.formData()
    email = formData.get('email')?.toString().trim().toLowerCase() ?? ''
    password = formData.get('password')?.toString() ?? ''
    totp = formData.get('totp')?.toString().trim() ?? ''
  }

  const cookieStore = await cookies()
  const supabase = makeSupabase(cookieStore)

  const { data, error } = await supabase.auth.signInWithPassword({ email, password })

  if (error || !data.user) {
    return NextResponse.json({ error: 'Incorrect email or password' }, { status: 401 })
  }

  // Only allow users marked rep via app_metadata (set server-side with service role)
  if (data.user.app_metadata?.role !== 'rep') {
    await supabase.auth.signOut()
    return NextResponse.json({ error: 'Incorrect email or password' }, { status: 401 })
  }

  // Check TOTP if configured. Uses a separate secret from admin
  // (REP_TOTP_SECRET vs ADMIN_TOTP_SECRET) so the two credentials stay
  // independent — a leaked rep code never grants admin access or vice versa.
  const totpSecret = process.env.REP_TOTP_SECRET
  if (totpSecret) {
    if (!totp || !verifyTotp(totpSecret, totp)) {
      await supabase.auth.signOut()
      return NextResponse.json({ error: 'Invalid 2FA code', require2fa: true }, { status: 401 })
    }
    // Proof of the code for middleware.ts, which otherwise only sees the
    // Supabase session (lib/two-factor-gate.ts).
    cookieStore.set(TWO_FACTOR_COOKIE.rep, await twoFactorToken(totpSecret, 'rep', data.user.id), twoFactorCookieOptions())
  }

  return NextResponse.json({ ok: true })
}

// GET /api/rep/auth?action=logout — handle logout
export async function GET(request: NextRequest) {
  const action = request.nextUrl.searchParams.get('action')
  if (action === 'logout') {
    const cookieStore = await cookies()
    const supabase = makeSupabase(cookieStore)
    await supabase.auth.signOut()
    const response = NextResponse.redirect(new URL('/rep/login', request.url), { status: 303 })
    // The tier cookie is plain (non-httpOnly, set client-side by
    // TierSwitcher) and outlives the Supabase session by design (30 days,
    // so a rep doesn't re-pick their tier every visit) — signOut() above
    // never touches it. Without clearing it here explicitly, a signed-out
    // browser keeps applying that tier's discount to every visitor on it
    // (useTierDiscount() reads the cookie unconditionally, no session
    // check) until the cookie expires on its own.
    response.cookies.set(TIER_COOKIE, '', { path: '/', maxAge: 0 })
    response.cookies.set(TWO_FACTOR_COOKIE.rep, '', { path: '/', maxAge: 0 })
    return response
  }
  return NextResponse.redirect(new URL('/rep', request.url), { status: 303 })
}
