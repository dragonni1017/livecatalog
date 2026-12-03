import { describe, expect, it } from 'vitest'
import { splitCustomerEmails } from '@/lib/customer-emails'
import { maxCreateFromEnv, runCustomerSync, type CustomerLinkRow, type CustomerSyncDeps } from '@/lib/customer-sync'
import type { ErplySyncCustomer } from '@/lib/erply'
import type { WooCustomer } from '@/lib/woo'

const erply = (customerID: string, email: string, tier: ErplySyncCustomer['tier'] = 'Wholesale'): ErplySyncCustomer =>
  ({ customerID, email, tier, firstName: null, lastName: null, companyName: null })
const woo = (id: number, email: string, role = 'default_wholesaler'): WooCustomer => ({ id, email, first_name: '', last_name: '', role })

/** Fakes for every dependency; `log` records the order of writes. */
function fakes(lists: { links?: CustomerLinkRow[]; erply?: ErplySyncCustomer[]; woo?: WooCustomer[]; skip?: string[] }) {
  const log: string[] = []
  let nextWoo = 900, nextErply = 5000
  const deps: CustomerSyncDeps = {
    loadLinks: async () => lists.links ?? [],
    getErplyCustomers: async () => lists.erply ?? [],
    getWooCustomers: async () => lists.woo ?? [],
    insertLink: async (r) => { log.push(`link ${r.email} erply:${r.erply_customer_id} woo:${r.woo_customer_id}`) },
    updateLinkTier: async (id, tier) => { log.push(`linkTier ${id} ${tier}`) },
    audit: async (r) => { log.push(`audit ${r.action}`) },
    createWooCustomer: async (i) => { log.push(`createWoo ${i.email}`); return { id: nextWoo++ } },
    updateWooCustomerRole: async (id, role) => { log.push(`role ${id} ${role}`) },
    createErplyCustomer: async (i) => { log.push(`createErply ${i.email} ${i.tier}`); return { customerID: String(nextErply++) } },
    loadSkipEmails: async () => lists.skip ?? ['junk@example.com'],
  }
  return { deps, log }
}

const apply = { dryRun: false, createWoo: true, maxCreate: 50 }

describe('splitCustomerEmails', () => {
  it('splits, lowercases and dedupes, dropping non-addresses', () => {
    expect(splitCustomerEmails(' A@x.com; b@x.com,a@x.com  junk ')).toEqual(['a@x.com', 'b@x.com'])
    expect(splitCustomerEmails(null)).toEqual([])
  })
})

describe('runCustomerSync', () => {
  it('links a multi-address Erply record to the Woo account at any of its addresses (Erply -> Woo)', async () => {
    const { deps, log } = fakes({ erply: [erply('1', 'a@x.com;b@x.com')], woo: [woo(10, 'b@x.com')] })
    const r = await runCustomerSync(deps, apply)
    expect(r).toMatchObject({ outcome: 'done', linkedExisting: 1, erplyCreated: 0, wooCreated: 0 })
    expect(log).toEqual(['link a@x.com;b@x.com erply:1 woo:10'])
  })

  it('links a Woo account to a multi-address Erply record instead of creating it in Erply (Woo -> Erply)', async () => {
    // Already linked under the full string: the Woo side must not create a duplicate.
    const links: CustomerLinkRow[] = [{ id: 1, email: 'a@x.com;b@x.com', erply_customer_id: '1', erply_tier: 'Wholesale', woo_customer_id: 10, woo_role_slug: 'default_wholesaler' }]
    const { deps, log } = fakes({ links, erply: [erply('1', 'a@x.com;b@x.com'), erply('2', 'c@x.com;d@x.com')], woo: [woo(10, 'a@x.com'), woo(11, 'b@x.com'), woo(12, 'd@x.com')] })
    const r = await runCustomerSync(deps, apply)
    expect(r).toMatchObject({ erplyCreated: 0, wooCreated: 0 })
    expect(log).toEqual(['link c@x.com;d@x.com erply:2 woo:12'])
  })

  it('never creates a multi-address Erply record on Woo', async () => {
    const { deps, log } = fakes({ erply: [erply('1', 'a@x.com;b@x.com')] })
    expect(await runCustomerSync(deps, apply)).toMatchObject({ skippedMultiAddress: 1, wooCreated: 0 })
    expect(log).toEqual([])
  })

  it('holds Woo account creation unless createWoo is on', async () => {
    const { deps, log } = fakes({ erply: [erply('1', 'new@x.com')] })
    expect(await runCustomerSync(deps, { ...apply, createWoo: false })).toMatchObject({ wooCreateHeld: 1, wooCreated: 0 })
    expect(log).toEqual([])
  })

  it('writes the audit row before each external write', async () => {
    const links: CustomerLinkRow[] = [{ id: 7, email: 't@x.com', erply_customer_id: '3', erply_tier: 'Wholesale', woo_customer_id: 13, woo_role_slug: 'default_wholesaler' }]
    const { deps, log } = fakes({ links, erply: [erply('1', 'new@x.com'), erply('3', 't@x.com', 'Exclusive')], woo: [woo(13, 't@x.com'), woo(20, 'signup@x.com', 'customer')] })
    const r = await runCustomerSync(deps, apply)
    expect(r).toMatchObject({ wooCreated: 1, wooRoleUpdated: 1, erplyCreated: 1 })
    expect(log).toEqual([
      'audit customer_sync_woo_created', 'createWoo new@x.com', 'link new@x.com erply:1 woo:900',
      'audit customer_sync_woo_role_updated', 'role 13 exclusive', 'linkTier 7 Exclusive',
      'audit customer_sync_erply_created', 'createErply signup@x.com Retail', 'link signup@x.com erply:5000 woo:20',
    ])
  })

  it('skips the Erply create when the audit write fails', async () => {
    const { deps, log } = fakes({ woo: [woo(20, 'signup@x.com', 'customer')] })
    deps.audit = async () => { throw new Error('audit down') }
    const r = await runCustomerSync(deps, apply)
    expect(r.erplyCreated).toBe(0)
    expect(r.errors).toHaveLength(1)
    expect(log).toEqual([])
  })

  it('a dry run writes nothing', async () => {
    const { deps, log } = fakes({ erply: [erply('1', 'new@x.com')], woo: [woo(20, 'signup@x.com', 'customer')] })
    const r = await runCustomerSync(deps, { ...apply, dryRun: true })
    expect(r).toMatchObject({ outcome: 'done', dryRun: true, wooCreated: 1, erplyCreated: 1 })
    expect(log).toEqual([])
  })

  it('refuses an apply run over the create cap and writes nothing', async () => {
    const { deps, log } = fakes({ woo: [woo(20, 's1@x.com', 'customer'), woo(21, 's2@x.com', 'customer'), woo(22, 's3@x.com', 'customer')] })
    const r = await runCustomerSync(deps, { ...apply, maxCreate: 2 })
    expect(r).toMatchObject({ outcome: 'refused', erplyCreated: 3 })
    expect(log).toEqual([])
  })

  it('skips staff accounts and the customer_sync_skips list', async () => {
    const { deps, log } = fakes({ woo: [woo(1, 'boss@x.com', 'administrator'), woo(2, 'Junk@Example.com', 'customer')] })
    expect(await runCustomerSync(deps, apply)).toMatchObject({ skippedStaffAccount: 1, skippedKnownNonSync: 1, erplyCreated: 0 })
    expect(log).toEqual([])
  })
})

describe('runCustomerSync: empty skip list', () => {
  it('refuses an apply run and writes nothing, but a dry run still counts', async () => {
    const { deps, log } = fakes({ woo: [woo(20, 'signup@x.com', 'customer')], skip: [] })
    const r = await runCustomerSync(deps, apply)
    expect(r).toMatchObject({ outcome: 'refused', erplyCreated: 1 })
    expect((r as { reason: string }).reason).toMatch(/customer_sync_skips is empty/)
    expect(log).toEqual([])
    expect(await runCustomerSync(deps, { ...apply, dryRun: true })).toMatchObject({ outcome: 'done', dryRun: true, erplyCreated: 1 })
  })
})

describe('maxCreateFromEnv', () => {
  it('defaults to 50 and accepts whole numbers', () => {
    expect(maxCreateFromEnv(undefined)).toBe(50)
    expect(maxCreateFromEnv('abc')).toBe(50)
    expect(maxCreateFromEnv('0')).toBe(0)
    expect(maxCreateFromEnv('120')).toBe(120)
  })
})
