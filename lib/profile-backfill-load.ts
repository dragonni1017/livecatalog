import type { getAdminClient } from '@/lib/supabase'
import { loadRepAccounts } from '@/lib/rep-accounts'
import { planProfiles, type BackfillAccount, type BackfillErplyRow, type BackfillOrder } from '@/lib/profile-backfill'

type Db = ReturnType<typeof getAdminClient>

/** Supabase caps a select at 1,000 rows, so read in pages. */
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

async function loadAccounts(db: Db): Promise<BackfillAccount[]> {
  const out: BackfillAccount[] = []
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
      })
    }
    if (users.length < 1000) break
  }
  return out
}

/** Everything planProfiles needs, read fresh (lib/profile-backfill.ts). */
export async function loadProfilePlan(db: Db) {
  const [accounts, profiles, erply, orders, reps] = await Promise.all([
    loadAccounts(db),
    readAll<{ email: string }>((a, b) => db.from('customers').select('email').range(a, b)),
    readAll<BackfillErplyRow>((a, b) => db.from('erply_customers').select('email, name, company, group_name').range(a, b)),
    readAll<BackfillOrder>((a, b) =>
      db
        .from('order_requests')
        .select('customer_email, customer_name, customer_company, created_at, placed_by_rep, rep_user_id, assigned_rep_email')
        .is('dismissed_at', null)
        .order('created_at')
        .range(a, b),
    ),
    loadRepAccounts(db),
  ])
  return {
    ...planProfiles({ accounts, existingEmails: profiles.map((p) => p.email), erply, orders, reps }),
    erplyLoaded: erply.length > 0,
  }
}
