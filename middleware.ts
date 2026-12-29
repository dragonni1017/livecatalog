import { createServerClient } from '@supabase/ssr'
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { CATALOG_COOKIE, hasCatalogAccess, isUngatedApi } from '@/lib/catalog-gate'
import { hasTwoFactor, TWO_FACTOR_COOKIE, twoFactorSecret, type GatedRole } from '@/lib/two-factor-gate'

/**
 * With a TOTP secret configured for the role, the Supabase session alone isn't
 * enough: the login route's signed two-factor cookie must also be there for
 * this user (lib/two-factor-gate.ts). Off (true) when no secret is set.
 */
async function passedTwoFactor(request: NextRequest, role: GatedRole, userId: string): Promise<boolean> {
  const secret = twoFactorSecret(role)
  if (!secret) return true
  return hasTwoFactor(request.cookies.get(TWO_FACTOR_COOKIE[role])?.value, secret, role, userId)
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request })

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let sessionUser: any = null

  if (supabaseUrl && supabaseAnonKey) {
    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() { return request.cookies.getAll() },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          response = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          )
        },
      },
    })
    const { data: { user } } = await supabase.auth.getUser()
    sessionUser = user
  }

  const { pathname, search } = request.nextUrl

  // ── Admin: Supabase Auth role gate ───────────────────────────────────────
  if (pathname.startsWith('/admin')) {
    if (pathname === '/admin/login') return response
    if (!sessionUser || sessionUser.app_metadata?.role !== 'admin' || !(await passedTwoFactor(request, 'admin', sessionUser.id))) {
      // API calls get a 401 with a JSON body, not a redirect to an HTML login
      // page. fetch() follows the redirect, lands on /admin/login, and the
      // caller's res.json() then throws on HTML — which surfaced to admins as
      // a misleading "Network error" when their session had simply expired.
      if (pathname.startsWith('/admin/api/')) {
        return NextResponse.json(
          { error: 'Your admin session has expired. Reload the page and sign in again.' },
          { status: 401 },
        )
      }
      const loginUrl = new URL('/admin/login', request.url)
      loginUrl.searchParams.set('from', pathname)
      return NextResponse.redirect(loginUrl)
    }
    return response
  }

  // ── Rep: Supabase Auth role gate ─────────────────────────────────────────
  // Same pattern as admin above, distinct role value — see
  // app/api/rep/auth/route.ts for how app_metadata.role='rep' gets checked
  // at login. /rep/api/* inherits this gate too (checked before the /api
  // bypass below), same as /admin/api/* inherits the admin gate.
  if (pathname.startsWith('/rep')) {
    // The quick start (static text, no data) opens without signing in: it
    // explains how to sign in, and the office prints it for new reps.
    if (pathname === '/rep/login' || pathname === '/rep/guide') return response
    if (!sessionUser || sessionUser.app_metadata?.role !== 'rep' || !(await passedTwoFactor(request, 'rep', sessionUser.id))) {
      const loginUrl = new URL('/rep/login', request.url)
      loginUrl.searchParams.set('from', pathname)
      return NextResponse.redirect(loginUrl)
    }
    return response
  }

  // The gate page and its API must stay reachable; APIs are called by the
  // browser after entry and aren't gated here.
  //
  // So /api/* is PUBLIC: nothing above checks a session for it. A route
  // that's admin-only belongs under /admin/api/*, which the admin gate
  // covers. /api/import sat here unauthenticated, writing products with the
  // service-role client, until 2026-10-01.
  if (pathname === '/enter') return response

  if (pathname.startsWith('/api')) {
    // With the catalog code ON, the catalog's own APIs (search, lookup,
    // cart pricing, orders, ...) need the same access as its pages, or
    // prices leak through them while the pages are locked. Sign-in, the
    // code check itself, and machine callers stay open (lib/catalog-gate.ts).
    // A JSON 401 rather than a redirect: fetch() would follow a redirect to
    // the HTML /enter page and fail to parse it.
    const code = process.env.CATALOG_ACCESS_CODE
    if (code && !isUngatedApi(pathname) && !(await hasCatalogAccess(request.cookies.get(CATALOG_COOKIE)?.value, code))) {
      return NextResponse.json({ error: 'Catalog access code required.' }, { status: 401 })
    }
    return response
  }

  // A customer clicking an emailed password-reset link has already proven
  // who they are via the Supabase grant in the URL/hash — bouncing them to
  // the shared-access-code gate here would drop that single-use grant with
  // no way back. /login and /register aren't exempted either (same gap),
  // left as-is since only this route was in scope for this fix.
  if (pathname === '/reset-password') return response

  // ── Catalog: optional shared access code ─────────────────────────────────
  // Dormant unless CATALOG_ACCESS_CODE is set, so the catalog stays public
  // until you turn the gate on by setting that env var.
  if (process.env.CATALOG_ACCESS_CODE) {
    // An HMAC of the code, not the literal 'granted' anyone could set by hand.
    if (!(await hasCatalogAccess(request.cookies.get(CATALOG_COOKIE)?.value, process.env.CATALOG_ACCESS_CODE))) {
      const enterUrl = new URL('/enter', request.url)
      enterUrl.searchParams.set('from', pathname + search)
      return NextResponse.redirect(enterUrl)
    }
  }

  return response
}

export const config = {
  // Run on everything except Next internals and static assets.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml).*)'],
}
