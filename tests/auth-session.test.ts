import { afterEach, describe, expect, it, vi } from 'vitest'
import { getBrowserSession, hasAuthCookie } from '@/lib/auth-session'

const getSession = vi.fn()
vi.mock('@/lib/auth-client', () => ({ getAuthClient: () => ({ auth: { getSession } }) }))

function withCookie(cookie: string) {
  vi.stubGlobal('document', { cookie })
}

afterEach(() => {
  vi.unstubAllGlobals()
  getSession.mockReset()
})

describe('hasAuthCookie', () => {
  it('sees the @supabase/ssr session cookie, whole or chunked', () => {
    withCookie('sb-abcd-auth-token=base64-xyz')
    expect(hasAuthCookie()).toBe(true)
    withCookie('lc_tier=w2; sb-abcd-auth-token.0=base64-xyz; sb-abcd-auth-token.1=more')
    expect(hasAuthCookie()).toBe(true)
  })

  it('ignores unrelated cookies', () => {
    withCookie('')
    expect(hasAuthCookie()).toBe(false)
    withCookie('lc_catalog=1; lc_tier=w2; xsb-auth-token=1')
    expect(hasAuthCookie()).toBe(false)
  })
})

describe('getBrowserSession', () => {
  it('returns null without loading supabase-js when there is no session cookie', async () => {
    withCookie('lc_catalog=1')
    expect(await getBrowserSession()).toBeNull()
    expect(getSession).not.toHaveBeenCalled()
  })

  it('asks supabase-js when a session cookie exists', async () => {
    withCookie('sb-abcd-auth-token=base64-xyz')
    const session = { user: { email: 'rep@example.com', app_metadata: { role: 'rep' } } }
    getSession.mockResolvedValue({ data: { session } })
    expect(await getBrowserSession()).toBe(session)
  })
})
