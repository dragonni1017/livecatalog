import type { getAdminClient } from '@/lib/supabase'
import { ilikeExact } from '@/lib/order-access'
import { ADDRESS_FIELDS, sameAddress, type CustomerAddress } from '@/lib/customer-addresses'

// A customer's ship-to addresses for a rep starting an order on their behalf
// (/rep/customers/[listId] → "Start an order" → the cart's picker). Two
// sources: the customer's own address book (customer_addresses, 0058) when
// they have a website account, then the ship-to of their past orders
// (order_requests.ship_*, 0034). QuickBooks' customer directory holds no
// addresses. The page only calls this after checking the customer is the
// signed-in rep's, and the list travels to the cart in LS_START_FOR_KEY.

export const MAX_SHIP_TO = 10

export interface PastOrderShipTo {
  reference_code: string
  ship_address1: string | null
  ship_address2: string | null
  ship_city: string | null
  ship_state: string | null
  ship_zip: string | null
}

/**
 * Saved addresses first (default on top), then past-order addresses newest
 * first, skipping incomplete ones and repeats. Ids are prefixed so a saved
 * address and an order can't collide in the cart's picker. The first entry
 * is what the cart prefills.
 */
export function mergeShipTo(saved: CustomerAddress[], orders: PastOrderShipTo[]): CustomerAddress[] {
  const out: CustomerAddress[] = []
  const add = (a: CustomerAddress) => {
    if (out.length >= MAX_SHIP_TO || out.some((o) => sameAddress(o, a))) return
    out.push(a)
  }
  const sorted = [...saved].sort((a, b) => Number(b.is_default) - Number(a.is_default))
  for (const a of sorted) add({ ...a, id: `saved:${a.id}` })
  for (const o of orders) {
    if (!o.ship_address1?.trim() || !o.ship_city?.trim() || !o.ship_state?.trim() || !o.ship_zip?.trim()) continue
    add({
      id: `order:${o.reference_code}`,
      label: `Order ${o.reference_code}`,
      address1: o.ship_address1.trim(),
      address2: o.ship_address2?.trim() || null,
      city: o.ship_city.trim(),
      state: o.ship_state.trim(),
      zip: o.ship_zip.trim(),
      is_default: false,
    })
  }
  return out
}

/** Website account ids for these emails (auth users, paged like lib/rep-accounts.ts). */
async function userIdsFor(db: ReturnType<typeof getAdminClient>, emails: string[]): Promise<string[]> {
  const want = new Set(emails)
  const ids: string[] = []
  const PER_PAGE = 1000
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: PER_PAGE })
    if (error) break
    const users = data?.users ?? []
    for (const u of users) if (u.email && want.has(u.email.toLowerCase())) ids.push(u.id)
    if (ids.length >= want.size || users.length < PER_PAGE) break
  }
  return ids
}

/**
 * Loads a customer's ship-to options. `hasAccount` skips the auth-user lookup
 * for customers with no website profile. Failures just mean fewer options.
 */
export async function loadCustomerShipTo(
  db: ReturnType<typeof getAdminClient>,
  emails: string[],
  hasAccount: boolean,
): Promise<CustomerAddress[]> {
  if (emails.length === 0) return []
  const [savedRes, orderResults] = await Promise.all([
    (async () => {
      if (!hasAccount) return [] as CustomerAddress[]
      const ids = await userIdsFor(db, emails)
      if (ids.length === 0) return []
      const { data } = await db.from('customer_addresses').select(ADDRESS_FIELDS).in('user_id', ids).order('created_at', { ascending: true })
      return (data ?? []) as CustomerAddress[]
    })().catch(() => [] as CustomerAddress[]),
    Promise.all(
      emails.map((e) =>
        db
          .from('order_requests')
          .select('reference_code, created_at, ship_address1, ship_address2, ship_city, ship_state, ship_zip')
          .ilike('customer_email', ilikeExact(e))
          .not('ship_address1', 'is', null)
          .is('dismissed_at', null)
          .order('created_at', { ascending: false })
          .limit(20),
      ),
    ).catch(() => []),
  ])
  const orders = orderResults
    .flatMap((r) => ((r.data ?? []) as (PastOrderShipTo & { created_at: string })[]))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
  return mergeShipTo(savedRes, orders)
}
