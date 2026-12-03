import type { getAdminClient } from '@/lib/supabase'
import type { CheckoutContact } from '@/lib/types'

// Active sales-rep accounts (app_metadata.role = 'rep', not banned). Used by
// /api/reps for the checkout's "Placed by (rep)" dropdown, and by /api/orders
// so order emails are only ever CC'd to a real rep: the CC fields come from
// the (public) checkout form, and without this check the order endpoint
// emailed any address typed in (security re-check 2026-12-03).

type Db = ReturnType<typeof getAdminClient>

/** Every active rep's email, lowercased. Pages through all users (not just the first 200). */
export async function listActiveRepEmails(db: Db): Promise<string[]> {
  const out: string[] = []
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw error
    const users = data?.users ?? []
    for (const u of users) {
      const banned = u.banned_until && new Date(u.banned_until).getTime() >= Date.now()
      if (u.app_metadata?.role === 'rep' && !banned && u.email) out.push(u.email.toLowerCase())
    }
    if (users.length < 1000) break
  }
  return [...new Set(out)].sort()
}

/**
 * The contact as the order EMAILS should see it: ccEmail / placedByRep kept
 * only when they are an active rep. The order itself still stores what was
 * typed; this only decides who gets copied on mail.
 */
export function withRepOnlyCc(contact: CheckoutContact, repEmails: Iterable<string>): CheckoutContact {
  const reps = new Set([...repEmails].map((e) => e.toLowerCase()))
  const keep = (v: string | undefined | null) => (v && reps.has(v.trim().toLowerCase()) ? v : undefined)
  return { ...contact, ccEmail: keep(contact.ccEmail), placedByRep: keep(contact.placedByRep) }
}
