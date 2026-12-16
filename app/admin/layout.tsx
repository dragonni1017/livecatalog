import type { Metadata } from 'next'

// Every admin tab reads "<page> · Admin" (each page sets its own title), so
// several open admin tabs can be told apart. Admin pages are never indexed.
export const metadata: Metadata = {
  title: { template: '%s · Admin', default: 'Admin · L & Y USA' },
  robots: { index: false, follow: false },
}

// Gives every /admin page a main landmark, so screen-reader users can jump
// straight to the content (axe: landmark-one-main and region on all 47 admin
// pages, 2026-12-07 scan). No styling: print / packing-slip pages are unchanged.
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <main>{children}</main>
}
