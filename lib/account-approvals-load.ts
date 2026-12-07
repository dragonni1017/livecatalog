import type { getAdminClient } from '@/lib/supabase'
import { loadRepAccounts } from '@/lib/rep-accounts'
import { buildApprovalQueue, type ApprovalAccount, type ApprovalOrder, type WaitingAccount } from '@/lib/account-approvals'
import type { ErplyMatchRow } from '@/lib/signup-erply-match'

type Db = ReturnType<typeof getAdminClient>

async function readAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

export async function loadAccounts(db: Db): Promise<ApprovalAccount[]> {
  const out: ApprovalAccount[] = []
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw new Error(error.message)
    const users = data?.users ?? []
    for (const u of users) {
      const meta = (u.user_metadata ?? {}) as { name?: unknown; company?: unknown }
      out.push({
        email: u.email,
        role: (u.app_metadata?.role as string | undefined) ?? null,
        name: typeof meta.name === 'string' ? meta.name : null,
        company: typeof meta.company === 'string' ? meta.company : null,
        created_at: u.created_at ?? null,
        last_sign_in_at: u.last_sign_in_at ?? null,
      })
    }
    if (users.length < 1000) break
  }
  return out
}

export interface TierOption { code: string; label: string }

/** The waiting queue plus the choices the page offers. */
export async function loadApprovalQueue(db: Db): Promise<{ waiting: WaitingAccount[]; tiers: TierOption[]; reps: string[] }> {
  const [accounts, profiles, orders, erply, reps, tierRows] = await Promise.all([
    loadAccounts(db),
    readAll<{ email: string }>((a, b) => db.from('customers').select('email').range(a, b)),
    readAll<ApprovalOrder>((a, b) =>
      db
        .from('order_requests')
        .select('customer_email, customer_name, customer_company, customer_phone, subtotal_cents, created_at, placed_by_rep, rep_user_id, assigned_rep_email')
        .is('dismissed_at', null)
        .order('created_at')
        .range(a, b),
    ),
    // Missing table (an old install) just means no Erply suggestions.
    readAll<ErplyMatchRow>((a, b) => db.from('erply_customers').select('customer_id, email, name, company, group_name').range(a, b)).catch(() => []),
    loadRepAccounts(db),
    db.from('price_tiers').select('code, label').eq('active', true).order('display_order'),
  ])
  const tiers = (tierRows.data ?? []) as TierOption[]
  const waiting = buildApprovalQueue({ accounts, profileEmails: profiles.map((p) => p.email), orders, erply, reps, activeTierCodes: tiers.map((t) => t.code) })
  return { waiting, tiers, reps: reps.map((r) => r.email.toLowerCase()).sort() }
}

/** Just the count, for the dashboard tile (no Erply matching). */
export async function countWaitingAccounts(db: Db): Promise<number> {
  const [accounts, profiles] = await Promise.all([
    loadAccounts(db),
    readAll<{ email: string }>((a, b) => db.from('customers').select('email').range(a, b)),
  ])
  const have = new Set(profiles.map((p) => p.email.toLowerCase()))
  const seen = new Set<string>()
  let n = 0
  for (const a of accounts) {
    const e = (a.email ?? '').toLowerCase()
    if (!e || seen.has(e) || a.role === 'admin' || a.role === 'rep' || have.has(e)) continue
    seen.add(e)
    n++
  }
  return n
}
