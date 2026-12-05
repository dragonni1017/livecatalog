import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  gate: false,
  user: null as { email?: string; app_metadata?: Record<string, unknown> } | null,
  tierCode: null as string | null,
  pricingCalls: 0,
}))
vi.mock('../lib/display-settings', () => ({ getDisplaySettings: async () => ({ prices_require_tier: state.gate }) }))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => state.user }))
vi.mock('../lib/customer-pricing', () => ({
  resolveCustomerPricing: async () => { state.pricingCalls++; return { discountPct: 0, caseMultiplier: null, tierCode: state.tierCode, tierLabel: null } },
}))

const { decideAudience, getPriceAudience } = await import('../lib/price-access')
const db = {} as never

beforeEach(() => {
  state.gate = false
  state.user = null
  state.tierCode = null
  state.pricingCalls = 0
})

describe('decideAudience', () => {
  it('gate off: everyone is priced (today)', () => {
    expect(decideAudience({ gate: false, user: null, hasActiveTier: false })).toBe('priced')
  })
  it('gate on: guest, no-tier, tiered, reps and admins', () => {
    expect(decideAudience({ gate: true, user: null, hasActiveTier: false })).toBe('guest')
    expect(decideAudience({ gate: true, user: { email: 'a@b.co', app_metadata: {} }, hasActiveTier: false })).toBe('no-tier')
    expect(decideAudience({ gate: true, user: { email: 'a@b.co', app_metadata: {} }, hasActiveTier: true })).toBe('priced')
    expect(decideAudience({ gate: true, user: { email: 'r@b.co', app_metadata: { role: 'rep' } }, hasActiveTier: false })).toBe('priced')
    expect(decideAudience({ gate: true, user: { email: 'x@b.co', app_metadata: { role: 'admin' } }, hasActiveTier: false })).toBe('priced')
  })
})

describe('getPriceAudience', () => {
  it('gate off never reads the session or the customer row', async () => {
    state.user = { email: 'a@b.co' }
    expect(await getPriceAudience(db)).toBe('priced')
    expect(state.pricingCalls).toBe(0)
  })
  it('gate on: an active tier on the profile prices the customer', async () => {
    state.gate = true
    expect(await getPriceAudience(db)).toBe('guest')
    state.user = { email: 'a@b.co', app_metadata: {} }
    expect(await getPriceAudience(db)).toBe('no-tier')
    state.tierCode = 'W'
    expect(await getPriceAudience(db)).toBe('priced')
  })
  it('reps and admins skip the customer lookup', async () => {
    state.gate = true
    state.user = { email: 'r@b.co', app_metadata: { role: 'rep' } }
    expect(await getPriceAudience(db)).toBe('priced')
    expect(state.pricingCalls).toBe(0)
  })
})
