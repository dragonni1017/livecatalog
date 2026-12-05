import type { User } from '@supabase/supabase-js'
import type { getAdminClient } from '@/lib/supabase'
import { getSessionUser } from '@/lib/auth-server'
import { getDisplaySettings } from '@/lib/display-settings'
import { resolveCustomerPricing } from '@/lib/customer-pricing'

// Who may see prices (display_settings.prices_require_tier, migration 0093).
//
//   'priced'  the gate is off (everyone, today's behaviour); or a rep or admin;
//             or a signed-in customer whose profile has an ACTIVE price tier.
//   'no-tier' signed in, gate on, but no active tier on their profile.
//   'guest'   not signed in, gate on.
//
// Every place that hands a price to a visitor asks this first when the gate
// is on: catalog prices come from /api/prices, the public product/cart APIs
// strip theirs, and order pages/emails hide totals. Catalog pages themselves
// are cached (ISR), so they render no prices at all while the gate is on.

export type PriceAudience = 'priced' | 'no-tier' | 'guest'

/** Pure decision. `hasActiveTier` = the session email's customer row has an active tier. */
export function decideAudience(opts: {
  gate: boolean
  user: Pick<User, 'email' | 'app_metadata'> | null
  hasActiveTier: boolean
}): PriceAudience {
  if (!opts.gate) return 'priced'
  if (!opts.user?.email) return 'guest'
  const role = opts.user.app_metadata?.role
  if (role === 'admin' || role === 'rep') return 'priced'
  return opts.hasActiveTier ? 'priced' : 'no-tier'
}

/** Is the "prices only for approved customers" gate on? */
export async function pricesGated(): Promise<boolean> {
  return (await getDisplaySettings()).prices_require_tier === true
}

/**
 * The current request's audience. Reads the session (cookies), so call it from
 * route handlers and dynamic pages only, never from a cached catalog page.
 */
export async function getPriceAudience(
  db: ReturnType<typeof getAdminClient>,
  opts: { gate?: boolean; user?: User | null } = {},
): Promise<PriceAudience> {
  const gate = opts.gate ?? (await pricesGated())
  if (!gate) return 'priced'
  const user = opts.user !== undefined ? opts.user : await getSessionUser()
  if (!user?.email) return 'guest'
  const role = user.app_metadata?.role
  if (role === 'admin' || role === 'rep') return 'priced'
  const pricing = await resolveCustomerPricing(db, user.email)
  return decideAudience({ gate, user, hasActiveTier: pricing.tierCode !== null })
}
