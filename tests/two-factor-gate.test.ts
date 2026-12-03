import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { hasTwoFactor, TWO_FACTOR_COOKIE, TWO_FACTOR_TTL_SECONDS, twoFactorToken } from '@/lib/two-factor-gate'

// The admin/rep two-factor code used to be checked only by the login routes;
// a session made directly with Supabase skipped it (security re-check
// 2026-12-03). middleware.ts now requires the signed cookie those routes set.

const st = vi.hoisted(() => ({
  user: null as null | { id: string; app_metadata: { role: string } },
  cookies: new Map<string, { value: string; opts?: Record<string, unknown> }>(),
  signedOut: 0,
  totpOk: true,
}))

vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: st.user } }),
      signInWithPassword: async () => (st.user ? { data: { user: st.user }, error: null } : { data: { user: null }, error: { message: 'bad' } }),
      signOut: async () => { st.signedOut++ },
    },
  }),
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    getAll: () => [],
    set: (name: string, value: string, opts?: Record<string, unknown>) => { st.cookies.set(name, { value, opts }) },
  }),
}))
vi.mock('../lib/totp', () => ({ verifyTotp: () => st.totpOk }))

const { middleware } = await import('../middleware')
const adminAuth = await import('../app/api/admin/auth/route')

const SECRET = 'JBSWY3DPEHPK3PXP'
const admin = { id: 'u-admin', app_metadata: { role: 'admin' } }
const visit = (path: string, cookie?: string) =>
  middleware(new NextRequest(`https://lyusa.app${path}`, { headers: cookie ? { cookie } : {} }))

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
  delete process.env.ADMIN_TOTP_SECRET
  delete process.env.REP_TOTP_SECRET
  st.user = null; st.cookies.clear(); st.signedOut = 0; st.totpOk = true
})

describe('two-factor token', () => {
  it('is valid only for the same user and role, unexpired and untampered', async () => {
    const now = Date.parse('2026-12-03T12:00:00Z')
    const t = await twoFactorToken(SECRET, 'admin', 'u1', now)
    expect(await hasTwoFactor(t, SECRET, 'admin', 'u1', now)).toBe(true)
    expect(await hasTwoFactor(t, SECRET, 'admin', 'u2', now)).toBe(false)
    expect(await hasTwoFactor(t, SECRET, 'rep', 'u1', now)).toBe(false)
    expect(await hasTwoFactor(t, 'OTHERSECRET', 'admin', 'u1', now)).toBe(false)
    expect(await hasTwoFactor(t, SECRET, 'admin', 'u1', now + (TWO_FACTOR_TTL_SECONDS + 1) * 1000)).toBe(false)
    const [exp, sig] = t.split('.')
    expect(await hasTwoFactor(`${Number(exp) + 999999}.${sig}`, SECRET, 'admin', 'u1', now)).toBe(false)
    expect(await hasTwoFactor('', SECRET, 'admin', 'u1', now)).toBe(false)
    expect(await hasTwoFactor('garbage', SECRET, 'admin', 'u1', now)).toBe(false)
  })
})

describe('middleware with two-factor on', () => {
  it('a valid admin session WITHOUT the cookie is turned away (the bypass)', async () => {
    process.env.ADMIN_TOTP_SECRET = SECRET
    st.user = admin
    const page = await visit('/admin')
    expect(page.status).toBe(307)
    expect(page.headers.get('location')).toContain('/admin/login')
    expect((await visit('/admin/api/products')).status).toBe(401)
  })

  it('the same session WITH the cookie gets in; another user\'s cookie does not', async () => {
    process.env.ADMIN_TOTP_SECRET = SECRET
    st.user = admin
    const mine = await twoFactorToken(SECRET, 'admin', 'u-admin')
    expect((await visit('/admin', `${TWO_FACTOR_COOKIE.admin}=${mine}`)).status).toBe(200)
    const theirs = await twoFactorToken(SECRET, 'admin', 'u-other')
    expect((await visit('/admin', `${TWO_FACTOR_COOKIE.admin}=${theirs}`)).status).toBe(307)
  })

  it('rep area: same rule with the rep secret', async () => {
    process.env.REP_TOTP_SECRET = SECRET
    st.user = { id: 'u-rep', app_metadata: { role: 'rep' } }
    expect((await visit('/rep')).status).toBe(307)
    const t = await twoFactorToken(SECRET, 'rep', 'u-rep')
    expect((await visit('/rep', `${TWO_FACTOR_COOKIE.rep}=${t}`)).status).toBe(200)
    // An admin two-factor cookie is not a rep one.
    const a = await twoFactorToken(SECRET, 'admin', 'u-rep')
    expect((await visit('/rep', `${TWO_FACTOR_COOKIE.rep}=${a}`)).status).toBe(307)
  })

  it('the login page itself stays reachable', async () => {
    process.env.ADMIN_TOTP_SECRET = SECRET
    expect((await visit('/admin/login')).status).toBe(200)
  })
})

describe('middleware with two-factor off (no secret)', () => {
  it('behaves as before: the admin role is enough', async () => {
    st.user = admin
    expect((await visit('/admin')).status).toBe(200)
  })
})

describe('admin login route', () => {
  const login = (totp: string) => adminAuth.POST(new NextRequest('https://lyusa.app/api/admin/auth', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'a@b.co', password: 'pw', totp }),
  }))

  it('sets the signed cookie only after a correct code', async () => {
    process.env.ADMIN_TOTP_SECRET = SECRET
    st.user = admin
    st.totpOk = false
    expect((await login('000000')).status).toBe(401)
    expect(st.cookies.has(TWO_FACTOR_COOKIE.admin)).toBe(false)
    st.totpOk = true
    expect((await login('123456')).status).toBe(200)
    const c = st.cookies.get(TWO_FACTOR_COOKIE.admin)!
    expect(await hasTwoFactor(c.value, SECRET, 'admin', 'u-admin')).toBe(true)
    expect(c.opts).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/' })
  })

  it('sign-out clears it', async () => {
    await adminAuth.GET(new NextRequest('https://lyusa.app/api/admin/auth?action=logout'))
    expect(st.cookies.get(TWO_FACTOR_COOKIE.admin)).toMatchObject({ value: '', opts: { maxAge: 0 } })
  })
})
