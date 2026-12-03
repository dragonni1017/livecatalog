import type { getAdminClient } from '@/lib/supabase'
import { getErplyCustomerDirectory, getErplyCustomerGroupIds, getErplyCustomerGroups, saveErplyCustomerGroups } from '@/lib/erply'
import { splitCustomerEmails } from '@/lib/customer-emails'
import { MAX_SET, tierChoice, type TierGroup } from '@/lib/customer-tier-choices'

export { MAX_SET, TIER_CHOICES, tierChoice, type TierGroup } from '@/lib/customer-tier-choices'

// Customer tier review (/admin/customer-tiers, migration 0086).
//
// A customer's tier lives in two places: Erply's customer group (Erply's price
// lists hang off it: Wholesale case x1.2, Distribution-Chain x1.1, Exclusive
// x1.5, Retail = retail) and lyusa.app's customers.price_tier_code. Setting a
// tier here writes both, Erply first, read back. ly-usa.com's Wholesale Suite
// role follows Erply through the daily customer sync (app/api/sync/customers).
//
// Nothing here suggests a tier: who gets which price is the owner's call. The
// page shows what we know (QuickBooks, lyusa.app orders, resale certificate,
// ly-usa.com account) next to each customer.

type Db = ReturnType<typeof getAdminClient>

export interface ErplyCustomerRow {
  customer_id: number
  email: string | null
  name: string | null
  company: string | null
  group_id: number | null
  group_name: string | null
  pulled_at: string
}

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

export async function loadErplyCustomers(db: Db): Promise<ErplyCustomerRow[]> {
  return readAll<ErplyCustomerRow>((a, b) => db.from('erply_customers').select('*').order('customer_id').range(a, b))
}

/**
 * Re-reads every Erply customer into erply_customers. Rows Erply no longer has
 * are removed. Refuses an empty read, which would look like "delete everything".
 */
export async function refreshErplyCustomers(db: Db): Promise<{ pulled: number; removed: number }> {
  const [customers, groups] = await Promise.all([getErplyCustomerDirectory(), getErplyCustomerGroups()])
  if (customers.length === 0) throw new Error('Erply returned no customers; nothing was changed')
  const groupName = new Map(groups.map((g) => [g.id, g.name]))
  const pulledAt = new Date().toISOString()
  // Every row carries every key (CLAUDE.md: bulk upsert sends the union of keys).
  const rows = customers.map((c) => ({
    customer_id: c.customerID,
    email: c.email,
    name: c.name,
    company: c.company,
    group_id: c.groupID,
    group_name: groupName.get(c.groupID) ?? null,
    pulled_at: pulledAt,
  }))
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from('erply_customers').upsert(rows.slice(i, i + 500), { onConflict: 'customer_id' })
    if (error) throw new Error(`saving the Erply customers failed: ${error.message}`)
  }
  const seen = new Set(rows.map((r) => r.customer_id))
  const stale = (await loadErplyCustomers(db)).filter((r) => !seen.has(Number(r.customer_id))).map((r) => r.customer_id)
  for (let i = 0; i < stale.length; i += 500) {
    const { error } = await db.from('erply_customers').delete().in('customer_id', stale.slice(i, i + 500))
    if (error) throw new Error(`removing old rows failed: ${error.message}`)
  }
  return { pulled: rows.length, removed: stale.length }
}

// ── Evidence ──────────────────────────────────────────────────────────────────

export interface CustomerEvidence {
  inQuickBooks: boolean
  orders: number
  lastOrderAt: string | null
  cert: 'verified' | 'pending' | 'rejected' | null
  /** lyusa.app's own tier for this email (customers.price_tier_code). */
  siteTier: string | null
  onLyUsa: boolean
}

export interface EvidenceSources {
  qbEmails: Set<string>
  orders: { customer_email: string; created_at: string }[]
  certs: { email: string; status: string }[]
  siteTiers: { email: string; price_tier_code: string | null }[]
  lyUsaCustomerIds: Set<string>
}

const CERT_RANK: Record<string, number> = { verified: 3, pending: 2, rejected: 1 }

/** What we know about each Erply customer, matched on every address in its email field. */
export function buildEvidence(rows: Pick<ErplyCustomerRow, 'customer_id' | 'email'>[], src: EvidenceSources): Map<number, CustomerEvidence> {
  const orders = new Map<string, { n: number; last: string }>()
  for (const o of src.orders) {
    for (const e of splitCustomerEmails(o.customer_email)) {
      const cur = orders.get(e)
      orders.set(e, { n: (cur?.n ?? 0) + 1, last: !cur || o.created_at > cur.last ? o.created_at : cur.last })
    }
  }
  const certs = new Map<string, string>()
  for (const c of src.certs) {
    const prev = certs.get(c.email)
    if (!prev || (CERT_RANK[c.status] ?? 0) > (CERT_RANK[prev] ?? 0)) certs.set(c.email, c.status)
  }
  const siteTiers = new Map(src.siteTiers.map((s) => [s.email.toLowerCase(), s.price_tier_code]))

  const out = new Map<number, CustomerEvidence>()
  for (const r of rows) {
    const emails = splitCustomerEmails(r.email)
    let n = 0, last: string | null = null, cert: string | null = null, siteTier: string | null = null
    for (const e of emails) {
      const o = orders.get(e)
      if (o) { n += o.n; if (!last || o.last > last) last = o.last }
      const c = certs.get(e)
      if (c && (!cert || (CERT_RANK[c] ?? 0) > (CERT_RANK[cert] ?? 0))) cert = c
      siteTier ??= siteTiers.get(e) ?? null
    }
    out.set(Number(r.customer_id), {
      inQuickBooks: emails.some((e) => src.qbEmails.has(e)),
      orders: n,
      lastOrderAt: last,
      cert: (cert as CustomerEvidence['cert']) ?? null,
      siteTier,
      onLyUsa: src.lyUsaCustomerIds.has(String(r.customer_id)),
    })
  }
  return out
}

export async function loadEvidenceSources(db: Db): Promise<EvidenceSources> {
  const [qb, orders, certs, siteTiers, links] = await Promise.all([
    readAll<{ email: string | null }>((a, b) => db.from('qb_customer_directory').select('email').order('qb_customer_list_id').range(a, b)),
    readAll<{ customer_email: string; created_at: string }>((a, b) => db.from('order_requests').select('customer_email, created_at').order('created_at').range(a, b)),
    readAll<{ email: string; status: string }>((a, b) => db.from('resale_certificates').select('email, status').order('email').range(a, b)),
    readAll<{ email: string; price_tier_code: string | null }>((a, b) => db.from('customers').select('email, price_tier_code').order('email').range(a, b)),
    readAll<{ erply_customer_id: string | null }>((a, b) => db.from('erply_woo_customer_links').select('erply_customer_id').order('id').range(a, b)),
  ])
  return {
    qbEmails: new Set(qb.flatMap((q) => splitCustomerEmails(q.email))),
    orders,
    certs,
    siteTiers,
    lyUsaCustomerIds: new Set(links.map((l) => String(l.erply_customer_id ?? '')).filter(Boolean)),
  }
}

// ── Filtering (the page) ──────────────────────────────────────────────────────

export type EvidenceFilter = 'any' | 'quickbooks' | 'orders' | 'cert' | 'lyusa' | 'none'

export interface TierFilters {
  tier?: string   // an Erply group name, or 'other' for groups that aren't a tier
  q?: string
  has?: EvidenceFilter
}

export function filterCustomers(rows: ErplyCustomerRow[], ev: Map<number, CustomerEvidence>, f: TierFilters): ErplyCustomerRow[] {
  const q = (f.q ?? '').trim().toLowerCase()
  return rows.filter((r) => {
    if (f.tier) {
      if (f.tier === 'other' ? !!tierChoice(r.group_name) : r.group_name !== f.tier) return false
    }
    if (q && ![r.name, r.company, r.email, String(r.customer_id)].some((v) => v && v.toLowerCase().includes(q))) return false
    const e = ev.get(Number(r.customer_id))
    switch (f.has) {
      case 'quickbooks': return !!e?.inQuickBooks
      case 'orders': return (e?.orders ?? 0) > 0
      case 'cert': return !!e?.cert
      case 'lyusa': return !!e?.onLyUsa
      case 'none': return !e || (!e.inQuickBooks && !e.orders && !e.cert && !e.onLyUsa)
      default: return true
    }
  })
}

// ── Setting a tier ────────────────────────────────────────────────────────────

export interface SetTierResult {
  changed: number
  unchanged: number
  siteTiersSet: number
  failed: { customerId: number; error: string }[]
}

/**
 * Sets the tier of the given Erply customers: an audit row per change first,
 * then Erply's groups (bulk), then a read-back from Erply. Only customers
 * whose new group reads back are updated here and get the matching lyusa.app
 * tier (customers.price_tier_code, a row per address, created if missing).
 */
export async function setCustomerTiers(db: Db, customerIds: number[], group: TierGroup, performedBy: string): Promise<SetTierResult> {
  const choice = tierChoice(group)
  if (!choice) throw new Error(`Not a tier: ${group}`)
  const ids = [...new Set(customerIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
  if (ids.length === 0) throw new Error('No customers given')
  if (ids.length > MAX_SET) throw new Error(`At most ${MAX_SET} customers at a time`)

  const target = (await getErplyCustomerGroups()).find((g) => g.name === group)
  if (!target) throw new Error(`Erply has no "${group}" customer group`)

  const rows: ErplyCustomerRow[] = []
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db.from('erply_customers').select('*').in('customer_id', ids.slice(i, i + 200))
    if (error) throw new Error(`reading the customers failed: ${error.message}`)
    rows.push(...((data ?? []) as ErplyCustomerRow[]))
  }
  const byId = new Map(rows.map((r) => [Number(r.customer_id), r]))
  const result: SetTierResult = { changed: 0, unchanged: 0, siteTiersSet: 0, failed: [] }
  for (const id of ids) if (!byId.has(id)) result.failed.push({ customerId: id, error: 'not in the Erply customer list here; refresh from Erply' })

  const toChange = rows.filter((r) => Number(r.group_id) !== target.id)
  if (toChange.length > 0) {
    const { error: auditErr } = await db.from('audit_log').insert(toChange.map((r) => ({
      action: 'customer_tier_set',
      entity_type: 'erply_customer',
      entity_id: String(r.customer_id),
      entity_label: r.company || r.name || r.email || String(r.customer_id),
      old_value: r.group_name ?? `group ${r.group_id}`,
      new_value: group,
      performed_by: performedBy,
    })))
    if (auditErr) throw new Error(`audit write failed, nothing was changed: ${auditErr.message}`)
  }

  const sendFailed = await saveErplyCustomerGroups(toChange.map((r) => ({ customerID: Number(r.customer_id), groupID: target.id })))
  const readBack = await getErplyCustomerGroupIds(rows.map((r) => Number(r.customer_id)))

  const confirmed: ErplyCustomerRow[] = []
  for (const r of rows) {
    const id = Number(r.customer_id)
    const now = readBack.get(id)
    if (now === target.id) {
      confirmed.push(r)
      if (Number(r.group_id) === target.id) result.unchanged++
      else result.changed++
    } else {
      result.failed.push({ customerId: id, error: sendFailed.get(id) ?? `Erply reads group ${now ?? 'nothing'} after the change` })
    }
  }

  const changedIds = confirmed.filter((r) => Number(r.group_id) !== target.id).map((r) => r.customer_id)
  for (let i = 0; i < changedIds.length; i += 200) {
    const { error } = await db.from('erply_customers').update({ group_id: target.id, group_name: group }).in('customer_id', changedIds.slice(i, i + 200))
    if (error) throw new Error(`Erply was changed, but saving it here failed (refresh from Erply): ${error.message}`)
  }

  const siteRows = [...new Set(confirmed.flatMap((r) => splitCustomerEmails(r.email)))].map((email) => ({ email, price_tier_code: choice.code }))
  for (let i = 0; i < siteRows.length; i += 500) {
    const { error } = await db.from('customers').upsert(siteRows.slice(i, i + 500), { onConflict: 'email' })
    if (error) throw new Error(`Erply was changed, but the lyusa.app tier failed: ${error.message}`)
  }
  result.siteTiersSet = siteRows.length
  return result
}
