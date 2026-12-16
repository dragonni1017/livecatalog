import type { Metadata } from 'next'

// The sign-in page is a client component, so its tab title lives here.
export const metadata: Metadata = { title: 'Sign in' }

export default function AdminLoginLayout({ children }: { children: React.ReactNode }) {
  return children
}
