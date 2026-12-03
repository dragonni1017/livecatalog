// The tiers /admin/customer-tiers can set (lib/customer-tiers.ts): each is an
// Erply customer group, with the lyusa.app price_tiers code that matches it.
// Separate from lib/customer-tiers.ts so the client table can import it
// without pulling in the Erply client.

export const TIER_CHOICES = [
  { group: 'Retail', code: 'retail', label: 'Retail' },
  { group: 'Wholesale', code: 'wholesale', label: 'Wholesale' },
  { group: 'Distribution-Chain', code: 'distribution_chain', label: 'Distribution Chain' },
  { group: 'Exclusive', code: 'exclusive', label: 'Exclusive' },
] as const
export type TierGroup = (typeof TIER_CHOICES)[number]['group']

export function tierChoice(group: string | null | undefined) {
  return TIER_CHOICES.find((t) => t.group === group) ?? null
}

/** Most customers a single set-tier call may change (the page sends bigger selections in chunks). */
export const MAX_SET = 500
