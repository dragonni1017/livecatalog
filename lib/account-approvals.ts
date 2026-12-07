// "New accounts waiting for approval" (/admin/approvals). With "prices only for
// approved customers" on, a signed-in customer sees prices only when a
// customers row with their email has an active tier (lib/price-access.ts).
// Waiting = a registered customer account (not admin/rep) with no customers
// row at all. Approving creates the row with a tier; "Keep at standard
// pricing" creates it with no tier, so the account leaves the queue.
// Pure; the loader is lib/account-approvals-load.ts.
import { tierChoice } from '@/lib/customer-tier-choices'
import { ownerOf, type OwnableOrder } from '@/lib/order-owner'
import type { RepAccount } from '@/lib/rep-attribution'
import { matchSignupToErply, type ErplyMatchRow, type MatchConfidence } from '@/lib/signup-erply-match'

export const STANDARD_PRICING_NOTE = 'reviewed: standard pricing'

export interface ApprovalAccount {
  email: string | null | undefined
  role?: string | null
  name?: string | null
  company?: string | null
  created_at?: string | null
  last_sign_in_at?: string | null
}
export interface ApprovalOrder extends OwnableOrder {
  customer_email: string | null
  customer_name: string | null
  customer_company: string | null
  customer_phone: string | null
  subtotal_cents: number | null
  created_at: string
}

export interface WaitingAccount {
  email: string
  name: string | null
  company: string | null
  phone: string | null
  signedUpAt: string | null
  lastSignInAt: string | null
  orderCount: number
  orderTotalCents: number
  /** Best Erply candidate, if any. */
  erply: { label: string; customerId: number; group: string | null; confidence: MatchConfidence; why: string } | null
  /** Tier to preselect: the email's own Erply group, else a HIGH/GOOD match's group. */
  suggestedTier: string | null
  suggestedTierWhy: string | null
  /** Owner of their latest order, if still a rep account. */
  suggestedRep: string | null
}

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/
const lower = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()
const clean = (s: string | null | undefined) => (s ?? '').trim() || null

export function buildApprovalQueue(input: {
  accounts: ApprovalAccount[]
  profileEmails: Iterable<string>
  orders: ApprovalOrder[]
  erply: ErplyMatchRow[]
  reps: RepAccount[]
  activeTierCodes: Iterable<string>
}): WaitingAccount[] {
  const profiles = new Set([...input.profileEmails].map(lower))
  const active = new Set(input.activeTierCodes)
  const ordersBy = new Map<string, ApprovalOrder[]>()
  for (const o of input.orders) {
    const e = lower(o.customer_email)
    if (e) ordersBy.set(e, [...(ordersBy.get(e) ?? []), o])
  }
  // Erply rows whose (single) email is exactly this address.
  const erplyByEmail = new Map<string, ErplyMatchRow[]>()
  for (const r of input.erply) {
    const e = lower(r.email)
    if (EMAIL_RE.test(e)) erplyByEmail.set(e, [...(erplyByEmail.get(e) ?? []), r])
  }

  const out: WaitingAccount[] = []
  const seen = new Set<string>()
  for (const a of input.accounts) {
    const email = lower(a.email)
    if (!email || seen.has(email)) continue
    seen.add(email)
    if (a.role === 'admin' || a.role === 'rep') continue
    if (profiles.has(email)) continue

    const orders = [...(ordersBy.get(email) ?? [])].sort((x, y) => y.created_at.localeCompare(x.created_at))
    const latest = orders[0]
    const name = clean(a.name) ?? clean(latest?.customer_name)
    const company = clean(a.company) ?? clean(latest?.customer_company)

    let suggestedTier: string | null = null
    let suggestedTierWhy: string | null = null
    const exact = erplyByEmail.get(email) ?? []
    const exactTiers = [...new Set(exact.map((r) => tierChoice(r.group_name)?.code ?? null))]
    if (exact.length && exactTiers.length === 1 && exactTiers[0]) {
      suggestedTier = exactTiers[0]
      suggestedTierWhy = `Erply customer with this email is ${exact[0].group_name}`
    }
    const best = matchSignupToErply({ email, name, company }, input.erply, 1)[0] ?? null
    if (!suggestedTier && best && (best.confidence === 'HIGH' || best.confidence === 'GOOD')) {
      const t = tierChoice(best.erply.group_name)?.code ?? null
      if (t) { suggestedTier = t; suggestedTierWhy = `${best.confidence} match to ${best.erply.company || best.erply.name} (${best.erply.group_name})` }
    }
    if (suggestedTier && !active.has(suggestedTier)) { suggestedTier = null; suggestedTierWhy = null }

    out.push({
      email, name, company,
      phone: clean(orders.find((o) => clean(o.customer_phone))?.customer_phone),
      signedUpAt: a.created_at ?? null,
      lastSignInAt: a.last_sign_in_at ?? null,
      orderCount: orders.length,
      orderTotalCents: orders.reduce((s, o) => s + (o.subtotal_cents ?? 0), 0),
      erply: best
        ? { label: best.erply.company || best.erply.name || `Erply #${best.erply.customer_id}`, customerId: best.erply.customer_id, group: best.erply.group_name, confidence: best.confidence, why: best.why.join('; ') }
        : null,
      suggestedTier, suggestedTierWhy,
      suggestedRep: latest ? ownerOf(latest, input.reps) : null,
    })
  }
  return out.sort((x, y) => (y.signedUpAt ?? '').localeCompare(x.signedUpAt ?? ''))
}

/** The email sent when an account is approved. No prices in it. */
export function approvalEmail(args: { greeting: string; tierLabel: string | null }): { subject: string; text: string } {
  const pricing = args.tierLabel
    ? `Your account is approved with ${args.tierLabel} pricing, so you'll see your prices on the catalog as soon as you sign in.\n\n`
    : `Your account has been reviewed and is ready to use.\n\n`
  return {
    subject: 'Your L & Y USA account is approved',
    text:
      `Hi ${args.greeting},\n\n` +
      `Thanks for signing up for the L & Y USA wholesale catalog.\n\n` +
      pricing +
      `Sign in here: https://lyusa.app/login\n\n` +
      `If you have any questions, just reply to this email.\n\n— L & Y USA`,
  }
}
