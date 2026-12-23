import { beforeEach, describe, expect, it, vi } from 'vitest'

// The nightly abandoned-cart email (lib/abandoned-cart.ts, run by /api/sync
// at midnight Pacific). Test carts at example.com bounced every night
// (2026-12): they're now marked handled without an email.

const st = vi.hoisted(() => ({
  sessions: [] as { id: string; email: string; name: string | null; items: unknown }[],
  sent: [] as { to: string }[],
  marked: [] as string[],
  log: [] as { recipient: string; error: string }[],
  fail: new Map<string, Error>(),
}))

vi.mock('../lib/email', async (orig) => ({
  ...(await orig<typeof import('../lib/email')>()),
  isSmtpConfigured: () => true,
  sendMail: async (m: { to: string }) => { const f = st.fail.get(m.to); if (f) throw f; st.sent.push(m); return 'sent' },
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
    if (table === 'email_log') {
      const q = { select: () => q, eq: () => q, gte: () => q, not: () => q, order: () => q, limit: async () => ({ data: st.log, error: null }) }
      return q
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
  st.log = []
  st.fail = new Map()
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

describe('bounced addresses (2026-12-23: a "Mailbox does not exist" bounce was retried every night)', () => {
  const bounce = "Can't send mail - all recipients were rejected: 550 5.4.6 An email sent to this address has been rejected with the reason 'Mailbox does not exist' within the last 30 days."
  it('an address that bounced before is skipped and the cart marked handled', async () => {
    st.log = [{ recipient: 'Real.Buyer@gmail.com', error: bounce }]
    await checkAbandonedCarts(db as never)
    expect(st.sent).toEqual([])
    expect(st.marked.sort()).toEqual(['s1', 's2'])
  })
  it('a send that bounces now: cart marked handled (not retried), no server error', async () => {
    st.fail.set('real.buyer@gmail.com', Object.assign(new Error(bounce), { responseCode: 550 }))
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await checkAbandonedCarts(db as never)
    expect(st.marked.sort()).toEqual(['s1', 's2'])
    expect(err).not.toHaveBeenCalled()
    err.mockRestore(); warn.mockRestore()
  })
  it('a temporary failure (mail server down, greylisting) is retried next time', async () => {
    st.fail.set('real.buyer@gmail.com', Object.assign(new Error("Can't send mail - all recipients were rejected: 450 4.2.0 greylisted, try again later"), { responseCode: 450 }))
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    await checkAbandonedCarts(db as never)
    expect(st.marked).toEqual(['s1'])
    err.mockRestore()
  })
})
