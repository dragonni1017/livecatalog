import type { Metadata } from 'next'

// The page is a client component, so its tab title lives here.
export const metadata: Metadata = { title: 'Apply for net terms' }

export default function CreditApplicationLayout({ children }: { children: React.ReactNode }) {
  return children
}
