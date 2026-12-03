// Two-factor proof for the admin and rep areas.
//
// The 6-digit code was only checked by the login routes (app/api/admin/auth,
// app/api/rep/auth), after Supabase's password sign-in. middleware.ts only
// checked the Supabase session's role, so anyone with the password could sign
// in through Supabase directly, set the session cookie and skip the code
// (security re-check 2026-12-03). Now the login route, once the code is
// verified, sets a cookie signed with the TOTP secret and bound to the user
// and role, and middleware requires it whenever that secret is configured.
//
// Web Crypto only: runs in middleware and in route handlers.

export type GatedRole = 'admin' | 'rep'

export const TWO_FACTOR_COOKIE: Record<GatedRole, string> = { admin: 'lc_admin_2fa', rep: 'lc_rep_2fa' }
/** How long one code entry lasts before the area asks again. */
export const TWO_FACTOR_TTL_SECONDS = 7 * 24 * 60 * 60

/** The configured TOTP secret for a role, or undefined when two-factor is off for it. */
export function twoFactorSecret(role: GatedRole, env: Record<string, string | undefined> = process.env): string | undefined {
  return (role === 'admin' ? env.ADMIN_TOTP_SECRET : env.REP_TOTP_SECRET) || undefined
}

const enc = new TextEncoder()

async function sign(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)))
  let s = ''
  for (const b of sig) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const message = (role: GatedRole, userId: string, exp: number) => `lyusa-2fa-v1|${role}|${userId}|${exp}`

/** Cookie value proving `userId` passed two-factor for `role`, valid until now + TTL. */
export async function twoFactorToken(secret: string, role: GatedRole, userId: string, nowMs = Date.now()): Promise<string> {
  const exp = Math.floor(nowMs / 1000) + TWO_FACTOR_TTL_SECONDS
  return `${exp}.${await sign(secret, message(role, userId, exp))}`
}

/** True when the cookie is a valid, unexpired proof for this user and role. */
export async function hasTwoFactor(cookieValue: string | undefined, secret: string, role: GatedRole, userId: string, nowMs = Date.now()): Promise<boolean> {
  if (!cookieValue || !userId) return false
  const dot = cookieValue.indexOf('.')
  if (dot < 1) return false
  const exp = Number(cookieValue.slice(0, dot))
  if (!Number.isInteger(exp) || exp * 1000 <= nowMs) return false
  const expected = await sign(secret, message(role, userId, exp))
  const given = cookieValue.slice(dot + 1)
  if (given.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i)
  return diff === 0
}

/** Cookie options: httpOnly, HTTPS-only outside local dev, whole site. */
export function twoFactorCookieOptions() {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/', maxAge: TWO_FACTOR_TTL_SECONDS }
}
