import { splitCustomerEmails } from '@/lib/customer-emails'
import type { ErplySyncCustomer } from '@/lib/erply'
import { DEFAULT_TIER, wooRoleForTier, type ErplyTier } from '@/lib/tier-mapping'
import { NON_CUSTOMER_WOO_ROLES, type WooCustomer } from '@/lib/woo'

// Erply <-> WooCommerce (ly-usa.com) customer reconcile, run by
// /api/sync/customers. Full pull of both lists, diffed against
// erply_woo_customer_links (migration 0019):
//   Erply -> Woo: link an existing Woo account with the same address, update the
//     Woo role when the Erply tier changed, and (only with
//     SYNC_CUSTOMERS_CREATE_WOO=true) create a Woo account.
//   Woo -> Erply: link an existing Erply customer with the same address, or
//     create one in DEFAULT_TIER.
//
// Invariants (docs/memory/project-erply-duplicate-customer-incident.md):
//   - never create on one side without first looking for the address on it.
//     Erply keeps several addresses in one email field, so every address of a
//     record counts (lib/customer-emails.ts);
//   - a multi-address Erply record is never created on Woo (Woo needs one);
//   - apply mode plans first and writes nothing when creates exceed the cap;
//   - one audit_log row before every external write.

export interface CustomerLinkRow {
  id: number
  email: string
  erply_customer_id: string | null
  erply_tier: string | null
  woo_customer_id: number | null
  woo_role_slug: string | null
}

type NewLink = {
  email: string
  erply_customer_id: string
  erply_tier: string
  woo_customer_id: number
  woo_role_slug: string | null
  last_sync_source: 'erply' | 'woo'
}

export interface AuditRow {
  action: 'customer_sync_woo_created' | 'customer_sync_woo_role_updated' | 'customer_sync_erply_created'
  entity_type: 'customer'
  entity_id: string
  entity_label: string
  old_value: string | null
  new_value: string
  performed_by: string
}

/** Everything that reads or writes outside this module, so tests can fake it. */
export interface CustomerSyncDeps {
  loadLinks(): Promise<CustomerLinkRow[]>
  getErplyCustomers(): Promise<ErplySyncCustomer[]>
  getWooCustomers(): Promise<WooCustomer[]>
  insertLink(row: NewLink): Promise<void>
  updateLinkTier(id: number, tier: string, roleSlug: string): Promise<void>
  audit(row: AuditRow): Promise<void>
  createWooCustomer(input: { email: string; firstName?: string | null; lastName?: string | null; roleSlug?: string | null }): Promise<{ id: number }>
  updateWooCustomerRole(wooCustomerId: number, roleSlug: string): Promise<unknown>
  createErplyCustomer(input: { email: string; firstName?: string | null; lastName?: string | null; tier: ErplyTier }): Promise<{ customerID: string }>
}

export interface CustomerSyncOptions {
  dryRun: boolean
  /** SYNC_CUSTOMERS_CREATE_WOO=true. ly-usa.com's "New account" email is on, so off by default. */
  createWoo: boolean
  /** SYNC_CUSTOMERS_MAX_CREATE: an apply run creating more than this on either side writes nothing. */
  maxCreate: number
}

export interface CustomerSyncCounts {
  wooCreated: number
  wooCreateHeld: number
  wooRoleUpdated: number
  erplyCreated: number
  linkedExisting: number
  skippedMultiAddress: number
  skippedBadEmail: number
  skippedWooLinkedElsewhere: number
  skippedNoRoleForTier: number
  skippedStaffAccount: number
  skippedKnownNonSync: number
  errors: string[]
}

export const PERFORMED_BY = 'cron /api/sync/customers'
export const DEFAULT_MAX_CREATE = 50

/**
 * ly-usa.com accounts never pushed to Erply. Triaged 2026-08-07: the 19
 * pre-2026 test/junk accounts (Dragon's call), plus real customers already in
 * Erply under a combined multi-address field. 18 of those 21 match by address
 * now (splitCustomerEmails) and were dropped 2026-12-03; the last 3 have no
 * address match in Erply, so they stay rather than become duplicates.
 */
const KNOWN_NON_SYNC_WOO_EMAILS = new Set([
  // Real customers, no address match in Erply (see above).
  'sibia@lyusa.com',
  'ollyollybr@gmail.com',
  'sol@redhot.lanoraredhot.la',
  // Pre-2026 test/junk accounts.
  'testdemo@gmail.com',
  'xya12@gmail.com',
  'carletonhughes@gmail.com',
  'dj@gmail.com',
  'test@aol.com',
  'test@gmail.com',
  'dhanaji.zende@consociatesolutions.com',
  'dhanaji.zende@consociatesolution.com',
  'ujfvhufgbed@gmail.com',
  'dhbydhbd@gmail.com',
  'test4@gmail.com',
  'test5@gmail.com',
  'test6@gmail.com',
  'test8@gmail.com',
  'testuser5678ts@gmail.com',
  'sachi1@gmail.com',
  'abir@gmail.com',
  'test1@gmail.com',
  'test3@gmail.com',
])

export function maxCreateFromEnv(v: string | undefined): number {
  const n = Number(v)
  return v !== undefined && v !== '' && Number.isInteger(n) && n >= 0 ? n : DEFAULT_MAX_CREATE
}

function emptyCounts(): CustomerSyncCounts {
  return {
    wooCreated: 0, wooCreateHeld: 0, wooRoleUpdated: 0, erplyCreated: 0, linkedExisting: 0,
    skippedMultiAddress: 0, skippedBadEmail: 0, skippedWooLinkedElsewhere: 0,
    skippedNoRoleForTier: 0, skippedStaffAccount: 0, skippedKnownNonSync: 0, errors: [],
  }
}

interface Lists {
  links: CustomerLinkRow[]
  erply: ErplySyncCustomer[]
  woo: WooCustomer[]
}

/**
 * One pass over both lists. dryRun counts everything and calls no writer.
 * The maps are rebuilt per pass, so a dry planning pass and the apply pass
 * see the same starting state.
 */
async function reconcile(lists: Lists, opts: CustomerSyncOptions, deps: CustomerSyncDeps): Promise<CustomerSyncCounts> {
  const { dryRun } = opts
  const result = emptyCounts()

  const linkByEmail = new Map<string, CustomerLinkRow>()
  const linkByAddress = new Map<string, CustomerLinkRow>()
  const linkByWooId = new Map<number, CustomerLinkRow>()
  const indexLink = (l: CustomerLinkRow) => {
    linkByEmail.set(l.email.toLowerCase(), l)
    for (const a of splitCustomerEmails(l.email)) if (!linkByAddress.has(a)) linkByAddress.set(a, l)
    if (l.woo_customer_id != null) linkByWooId.set(Number(l.woo_customer_id), l)
  }
  lists.links.forEach(indexLink)

  const erplyByAddress = new Map<string, ErplySyncCustomer>()
  for (const c of lists.erply) {
    for (const a of splitCustomerEmails(c.email)) if (!erplyByAddress.has(a)) erplyByAddress.set(a, c)
  }
  const wooByEmail = new Map<string, WooCustomer>()
  for (const w of lists.woo) {
    const e = w.email?.trim().toLowerCase()
    if (e && !wooByEmail.has(e)) wooByEmail.set(e, w)
  }

  // Records the link in Supabase (apply) and in the maps (both modes), so the
  // second loop sees what the first one linked or created in this pass.
  async function recordLink(row: NewLink) {
    const stored: CustomerLinkRow = { id: -1, ...row, email: row.email.toLowerCase() }
    if (!dryRun) await deps.insertLink({ ...row, email: stored.email })
    indexLink(stored)
  }

  // ── 1. Erply -> Woo ──────────────────────────────────────────────────
  for (const c of lists.erply) {
    const fullEmail = c.email.trim().toLowerCase()
    const existingLink = linkByEmail.get(fullEmail)
    const role = wooRoleForTier(c.tier)
    try {
      if (!existingLink) {
        const addresses = splitCustomerEmails(fullEmail)
        const existingWoo = addresses.map((a) => wooByEmail.get(a)).find(Boolean)
        if (existingWoo) {
          // Already on Woo under one of its addresses: link, never create.
          if (linkByWooId.has(existingWoo.id)) {
            result.skippedWooLinkedElsewhere++
            continue
          }
          await recordLink({ email: fullEmail, erply_customer_id: c.customerID, erply_tier: c.tier, woo_customer_id: existingWoo.id, woo_role_slug: role?.slug ?? null, last_sync_source: 'erply' })
          result.linkedExisting++
          continue
        }
        if (addresses.length > 1) { result.skippedMultiAddress++; continue }
        if (addresses.length === 0) { result.skippedBadEmail++; continue }
        if (!role) { result.skippedNoRoleForTier++; continue }
        if (!opts.createWoo) { result.wooCreateHeld++; continue }

        let wooCustomerId = -(1000000 + result.wooCreated) // dry run: synthetic, only keys the maps
        if (!dryRun) {
          await deps.audit({ action: 'customer_sync_woo_created', entity_type: 'customer', entity_id: c.customerID, entity_label: addresses[0], old_value: null, new_value: `ly-usa.com account, role ${role.slug}`, performed_by: PERFORMED_BY })
          wooCustomerId = (await deps.createWooCustomer({ email: addresses[0], firstName: c.firstName, lastName: c.lastName ?? c.companyName, roleSlug: role.slug })).id
        }
        await recordLink({ email: fullEmail, erply_customer_id: c.customerID, erply_tier: c.tier, woo_customer_id: wooCustomerId, woo_role_slug: role.slug, last_sync_source: 'erply' })
        result.wooCreated++
      } else if (existingLink.erply_tier !== c.tier && existingLink.woo_customer_id) {
        // Tier changed in Erply since the last sync.
        if (!role) { result.skippedNoRoleForTier++; continue }
        if (!dryRun) {
          await deps.audit({ action: 'customer_sync_woo_role_updated', entity_type: 'customer', entity_id: c.customerID, entity_label: fullEmail, old_value: `${existingLink.erply_tier ?? 'none'} (${existingLink.woo_role_slug ?? 'no role'})`, new_value: `${c.tier} (${role.slug})`, performed_by: PERFORMED_BY })
          await deps.updateWooCustomerRole(Number(existingLink.woo_customer_id), role.slug)
          await deps.updateLinkTier(existingLink.id, c.tier, role.slug)
        }
        result.wooRoleUpdated++
      }
    } catch (err) {
      result.errors.push(`erply->woo ${c.customerID}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // ── 2. Woo -> Erply ──────────────────────────────────────────────────
  for (const wc of lists.woo) {
    const email = wc.email?.trim().toLowerCase()
    if (!email) continue
    if (linkByWooId.has(wc.id) || linkByAddress.has(email)) continue // already linked
    if (NON_CUSTOMER_WOO_ROLES.has(wc.role)) { result.skippedStaffAccount++; continue }
    if (KNOWN_NON_SYNC_WOO_EMAILS.has(email)) { result.skippedKnownNonSync++; continue }
    try {
      const existingErply = erplyByAddress.get(email)
      if (existingErply) {
        // Already in Erply, possibly as one address of several: link, never create.
        await recordLink({ email: existingErply.email.trim().toLowerCase(), erply_customer_id: existingErply.customerID, erply_tier: existingErply.tier, woo_customer_id: wc.id, woo_role_slug: wooRoleForTier(existingErply.tier)?.slug ?? null, last_sync_source: 'woo' })
        result.linkedExisting++
        continue
      }
      const tier: ErplyTier = DEFAULT_TIER
      let erplyCustomerId = String(-(2000000 + result.erplyCreated)) // dry run: synthetic
      if (!dryRun) {
        await deps.audit({ action: 'customer_sync_erply_created', entity_type: 'customer', entity_id: `woo:${wc.id}`, entity_label: email, old_value: null, new_value: `Erply customer, tier ${tier}`, performed_by: PERFORMED_BY })
        erplyCustomerId = (await deps.createErplyCustomer({ email: wc.email, firstName: wc.first_name || null, lastName: wc.last_name || null, tier })).customerID
      }
      await recordLink({ email, erply_customer_id: erplyCustomerId, erply_tier: tier, woo_customer_id: wc.id, woo_role_slug: wooRoleForTier(tier)?.slug ?? null, last_sync_source: 'woo' })
      result.erplyCreated++
    } catch (err) {
      result.errors.push(`woo->erply ${wc.id}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return result
}

export type CustomerSyncResult =
  | ({ outcome: 'done'; dryRun: boolean } & CustomerSyncCounts)
  | ({ outcome: 'refused'; reason: string } & CustomerSyncCounts)

/**
 * Loads both lists once, then: dry run -> one counting pass. Apply -> a
 * counting pass first; over the cap on either side means nothing is written.
 */
export async function runCustomerSync(deps: CustomerSyncDeps, opts: CustomerSyncOptions): Promise<CustomerSyncResult> {
  const lists: Lists = {
    links: await deps.loadLinks(),
    erply: await deps.getErplyCustomers(),
    woo: await deps.getWooCustomers(),
  }
  const plan = await reconcile(lists, { ...opts, dryRun: true }, deps)
  if (opts.dryRun) return { outcome: 'done', dryRun: true, ...plan }

  const over = [
    plan.erplyCreated > opts.maxCreate ? `would create ${plan.erplyCreated} Erply customers` : '',
    plan.wooCreated > opts.maxCreate ? `would create ${plan.wooCreated} ly-usa.com accounts` : '',
  ].filter(Boolean)
  if (over.length) {
    return { outcome: 'refused', reason: `${over.join(' and ')} (limit ${opts.maxCreate}, SYNC_CUSTOMERS_MAX_CREATE). Nothing was written.`, ...plan }
  }
  return { outcome: 'done', dryRun: false, ...(await reconcile(lists, opts, deps)) }
}
