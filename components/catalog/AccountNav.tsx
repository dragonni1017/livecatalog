'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { getBrowserSession } from '@/lib/auth-session'

export default function AccountNav() {
  const [signedIn, setSignedIn] = useState<boolean | undefined>(undefined)
  const pathname = usePathname()

  // Re-checked on every navigation (sign-in and sign-out both navigate:
  // login -> router.push(from), LogoutButton -> router.push('/')) and on
  // pageshow (bfcache restores). Replaces an onAuthStateChange subscription,
  // which needed supabase-js loaded on every page for every visitor.
  useEffect(() => {
    let cancelled = false
    function check() {
      getBrowserSession().then((s) => { if (!cancelled) setSignedIn(!!s) })
    }
    check()
    window.addEventListener('pageshow', check)
    return () => {
      cancelled = true
      window.removeEventListener('pageshow', check)
    }
  }, [pathname])

  // Avoid flash — render nothing until session state is known
  if (signedIn === undefined) return null

  if (signedIn) {
    return (
      <Link
        href="/account"
        className="px-1 py-2 text-xs font-medium text-gray-600 hover:text-red-600"
      >
        Account
      </Link>
    )
  }

  return (
    // No prefetch: the login page carries supabase-js, and prefetching it
    // from every page's header would download it for every anonymous visitor.
    <Link
      href="/login"
      prefetch={false}
      className="px-1 py-2 text-xs font-medium text-gray-600 hover:text-red-600"
    >
      Login
    </Link>
  )
}
