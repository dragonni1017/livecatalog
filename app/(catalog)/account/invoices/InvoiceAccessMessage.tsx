import Link from 'next/link'
import { OFFICE_PHONE } from '@/lib/customer-invoices'

// Why a login sees no invoices (lib/customer-invoices.ts invoiceAccess). No data either way.
export default function InvoiceAccessMessage({ reason }: { reason: 'signin' | 'unconfirmed' | 'unmatched' | 'paused' }) {
  const text = {
    signin: <>Sign in to see your invoices. <Link href="/login?from=/account/invoices" className="font-semibold underline">Sign in</Link></>,
    unconfirmed: <>Confirm your email address first (check your inbox for the link we sent), then come back here.</>,
    paused: <>For your invoices and balance, call the office at <a href={`tel:${OFFICE_PHONE}`} className="font-semibold underline">{OFFICE_PHONE}</a>.</>,
    unmatched: <>We couldn&apos;t match your login to your account in our books yet. Call the office at <a href={`tel:${OFFICE_PHONE}`} className="font-semibold underline">{OFFICE_PHONE}</a> and we&apos;ll connect it, or ask for your balance.</>,
  }[reason]
  return <p className="mt-4 rounded-xl border border-gray-200 bg-white p-5 text-sm text-gray-700">{text}</p>
}
