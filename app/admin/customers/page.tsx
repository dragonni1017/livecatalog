import { getAdminClient } from '@/lib/supabase'
import CustomerTable from './CustomerTable'
import BackfillProfilesPanel from './BackfillProfilesPanel'
import { listActiveRepEmails } from '@/lib/reps'
import type { AccountInfo } from './InviteCell'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Customers' }

export const dynamic = 'force-dynamic'

export interface Customer {
  id: string
  email: string
  name: string | null
  company: string | null
  discount_percent: number
  price_tier_code: string | null
  /** Sales rep (migration 0092): owns this customer's new orders. */
  assigned_rep_email?: string | null
  notes: string | null
  created_at: string
  updated_at: string
  order_count: number
}

export interface TierOption {
  code: string
  label: string
}

export default async function CustomersPage() {
  let customers: Customer[] = []
  let tiers: TierOption[] = []
  let reps: string[] = []
  const accounts: Record<string, AccountInfo> = {}
  const invites: Record<string, string> = {}
  try {
    const db = getAdminClient()
    const [{ data: rows }, { data: orderRows }, { data: tierRows }] = await Promise.all([
      db.from('customers').select('*').order('company').order('name'),
      db.from('order_requests').select('customer_email'),
      db.from('price_tiers').select('code, label').eq('active', true).order('display_order'),
    ])

    const countByEmail: Record<string, number> = {}
    for (const o of orderRows ?? []) {
      const key = (o.customer_email ?? '').toLowerCase()
      if (key) countByEmail[key] = (countByEmail[key] ?? 0) + 1
    }

    customers = (rows ?? []).map((c) => ({
      ...(c as Omit<Customer, 'order_count'>),
      order_count: countByEmail[c.email?.toLowerCase() ?? ''] ?? 0,
    }))
    tiers = tierRows ?? []
    reps = await listActiveRepEmails(db).catch(() => [])

    // Website accounts by email, for the "Website account" column / Send invite.
    for (let page = 1; page <= 50; page++) {
      const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 })
      if (error) break
      const users = data?.users ?? []
      for (const u of users) {
        const role = u.app_metadata?.role
        if (u.email) accounts[u.email.toLowerCase()] = { lastSignInAt: u.last_sign_in_at ?? null, staff: role === 'admin' || role === 'rep' }
      }
      if (users.length < 1000) break
    }
    const { data: inviteRows } = await db.from('email_log').select('recipient, sent_at').eq('kind', 'customer_invite').neq('status', 'failed').order('sent_at')
    for (const r of inviteRows ?? []) invites[r.recipient.toLowerCase()] = r.sent_at
  } catch {
    customers = []
  }

  return (
    <CustomerTable
      initialCustomers={customers}
      tiers={tiers}
      reps={reps}
      accounts={accounts}
      invites={invites}
      topPanel={<BackfillProfilesPanel tierLabels={Object.fromEntries(tiers.map((t) => [t.code, t.label]))} />}
    />
  )
}
