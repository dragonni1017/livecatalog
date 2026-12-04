'use client'

import type { Session } from '@supabase/supabase-js'

// Session check for components on every catalog page (header, Add buttons)
// that must not put supabase-js (~60 KB gzipped) in every page's bundle.
//
// @supabase/ssr keeps the session in a readable `sb-<ref>-auth-token` cookie
// (possibly chunked: `.0`, `.1`). No such cookie means nobody is signed in,
// so anonymous visitors never download the library at all; anyone with one
// loads it on demand and gets the same answer getSession() always gave.
export function hasAuthCookie(): boolean {
  return /(?:^|;\s*)sb-[^=;]*-auth-token/.test(document.cookie)
}

export async function getBrowserSession(): Promise<Session | null> {
  if (!hasAuthCookie()) return null
  const { getAuthClient } = await import('./auth-client')
  const { data } = await getAuthClient().auth.getSession()
  return data.session
}
