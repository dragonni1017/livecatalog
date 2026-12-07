// "Create profiles for registered accounts" on /admin/customers. Customer
// pricing hangs off a customers row keyed by email (lib/customer-pricing.ts),
// and most website accounts never got one, so they get no tier. This plans one
// profile per registered customer account that has none:
//   tier: copied from their Erply customer group (lib/customer-tier-choices.ts),
//         i.e. what they already pay in Erply / in store. No Erply match, a
//         non-tier group, or Erply records that disagree -> no tier.
//   rep:  the owner of their most recent order, if still a rep account
//         (lib/order-owner.ts ownerOf); else none.
// Existing profiles are never touched. Pure: the loader is lib/profile-backfill-load.ts.
import { ownerOf, type OwnableOrder } from '@/lib/order-owner'
import { tierChoice } from '@/lib/customer-tier-choices'
import type { RepAccount } from '@/lib/rep-attribution'

export interface BackfillAccount {
  email: string | null | undefined
  role?: string | null
  name?: string | null
  company?: string | null
}
export interface BackfillErplyRow {
  email: string | null
  name: string | null
  company: string | null
  group_name: string | null
}
export interface BackfillOrder extends OwnableOrder {
  customer_email: string | null
  customer_name: string | null
  customer_company: string | null
  created_at: string
}

export interface PlannedProfile {
  email: string
  name: string | null
  company: string | null
  price_tier_code: string | null
  assigned_rep_email: string | null
  /** Why the tier is what it is, for the preview. */
  tier_note: string
  rep_note: string
}

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/
const norm = (e: string | null | undefined) => (e ?? '').trim().toLowerCase()
const clean = (s: string | null | undefined) => (s ?? '').trim() || null

export function planProfiles(input: {
  accounts: BackfillAccount[]
  existingEmails: Iterable<string>
  erply: BackfillErplyRow[]
  orders: BackfillOrder[]
  reps: RepAccount[]
}): { create: PlannedProfile[]; alreadyHaveProfile: number; skipped: { email: string; why: string }[] } {
  const existing = new Set([...input.existingEmails].map(norm))
  const erplyByEmail = new Map<string, BackfillErplyRow[]>()
  for (const r of input.erply) {
    const e = norm(r.email)
    if (!EMAIL_RE.test(e)) continue // blank, or several addresses in one field
    erplyByEmail.set(e, [...(erplyByEmail.get(e) ?? []), r])
  }
  const ordersByEmail = new Map<string, BackfillOrder[]>()
  for (const o of input.orders) {
    const e = norm(o.customer_email)
    if (e) ordersByEmail.set(e, [...(ordersByEmail.get(e) ?? []), o])
  }

  const create: PlannedProfile[] = []
  const skipped: { email: string; why: string }[] = []
  let alreadyHaveProfile = 0
  const seen = new Set<string>()
  for (const a of input.accounts) {
    const email = norm(a.email)
    if (!email || seen.has(email)) continue
    seen.add(email)
    if (a.role === 'admin' || a.role === 'rep') continue // staff, not customers
    if (!EMAIL_RE.test(email)) { skipped.push({ email, why: 'not a usable email address' }); continue }
    if (existing.has(email)) { alreadyHaveProfile++; continue }

    const erply = erplyByEmail.get(email) ?? []
    const tiers = [...new Set(erply.map((r) => tierChoice(r.group_name)?.code ?? null))]
    let price_tier_code: string | null = null
    let tier_note: string
    if (erply.length === 0) tier_note = 'not in Erply'
    else if (tiers.length > 1) tier_note = `Erply records disagree (${[...new Set(erply.map((r) => r.group_name ?? 'no group'))].join(' / ')})`
    else if (tiers[0] === null) tier_note = `Erply group "${erply[0].group_name ?? 'none'}" is not a price tier`
    else { price_tier_code = tiers[0]; tier_note = `from Erply group ${erply[0].group_name}` }

    const orders = [...(ordersByEmail.get(email) ?? [])].sort((x, y) => y.created_at.localeCompare(x.created_at))
    const owner = orders.length ? ownerOf(orders[0], input.reps) : null
    const rep_note = owner ? 'owner of their latest order' : orders.length ? 'latest order has no rep' : 'no orders'

    create.push({
      email,
      name: clean(a.name) ?? clean(erply[0]?.name) ?? clean(orders[0]?.customer_name),
      company: clean(a.company) ?? clean(erply[0]?.company) ?? clean(orders[0]?.customer_company),
      price_tier_code,
      assigned_rep_email: owner,
      tier_note,
      rep_note,
    })
  }
  create.sort((x, y) => x.email.localeCompare(y.email))
  return { create, alreadyHaveProfile, skipped }
}
