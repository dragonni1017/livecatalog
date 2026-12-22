import type { Metadata } from 'next'

// Every rep tab reads "<page> · Rep" (each page sets its own title). Rep
// pages are behind a login and never indexed.
export const metadata: Metadata = {
  title: { template: '%s · Rep', default: 'Rep · L & Y USA' },
  robots: { index: false, follow: false },
}

// Gives every /rep page a main landmark, so screen-reader users can jump
// straight to the content (axe: landmark-one-main, region).
export default function RepLayout({ children }: { children: React.ReactNode }) {
  return <main>{children}</main>
}
