import { beforeEach, describe, expect, it, vi } from 'vitest'

// The nightly abandoned-cart email (lib/abandoned-cart.ts, run by /api/sync
// at midnight Pacific). Test carts at example.com bounced every night
// (2026-12): they're now marked handled without an email.

const st = vi.hoisted(() => ({
  sessions: [] as { id: string; email: string; name: string | null; items: unknown }[],
  sent: [] as { to: string }[],
  marked: [] as string[],
}))

vi.mock('../lib/email', async (orig) => ({
  ...(await orig<typeof import('../lib/email')>()),
  isSmtpConfigured: () => true,
  sendMail: async (m: { to: string }) => { st.sent.push(m); return 'sent' },
}))

const db = {
  from: (table: string) => {
    if (table === 'cart_sessions') {
      const b = {
        select: () => b, is: () => b, lt: () => b,
        limit: async () => ({ data: st.sessions, error: null }),
        update: () => ({ eq: async (_k: string, id: string) => { st.marked.push(id); return { error: null } } }),
      }
      return b
    }
    // products: every SKU is a visible product.
    const p = { select: () => p, in: () => p, eq: () => p, then: (res: (v: unknown) => void) => res({ data: [{ sku: 'A1', name: 'Bow' }], error: null }) }
    return p
  },
}

const { checkAbandonedCarts } = await import('../lib/abandoned-cart')

beforeEach(() => {
  st.sent = []
  st.marked = []
  st.sessions = [
    { id: 's1', email: 'e2etest-buyer-1796837035172@example.com', name: 'Pat Buyer', items: [{ sku: 'A1', qty: 2 }] },
    { id: 's2', email: 'real.buyer@gmail.com', name: 'Real', items: [{ sku: 'A1', qty: 1 }] },
  ]
})

describe('checkAbandonedCarts', () => {
  it('emails a real address, skips a test address, marks both handled', async () => {
    await checkAbandonedCarts(db as never)
    expect(st.sent.map((m) => m.to)).toEqual(['real.buyer@gmail.com'])
    expect(st.marked.sort()).toEqual(['s1', 's2'])
  })
})
