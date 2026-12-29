import { beforeEach, describe, expect, it, vi } from 'vitest'

const { sendMail, bounced } = vi.hoisted(() => ({ sendMail: vi.fn(async () => {}), bounced: new Set<string>() }))
vi.mock('@/lib/email', async (orig) => ({
  ...(await orig<typeof import('@/lib/email')>()),
  isSmtpConfigured: () => true,
  sendMail,
  bouncedRecipients: async () => bounced,
}))

import { checkBackInStockAndNotify } from '@/lib/back-in-stock-notify'

const product = (over: Record<string, unknown>) => ({
  name: 'Thing', sku: 'T1', stock_qty: 10, is_active: true, manually_hidden: false, ...over,
})

// select/is on back_in_stock_requests, update/eq to mark notified.
function fakeDb(requests: { id: string; product: unknown }[]) {
  const marked: string[] = []
  const db = {
    from: () => ({
      select: () => ({
        is: async () => ({
          data: requests.map((r) => ({ email: `${r.id}@example.com`, product_id: `p-${r.id}`, ...r })),
          error: null,
        }),
      }),
      update: () => ({
        eq: async (_col: string, id: string) => {
          marked.push(id)
          return { error: null }
        },
      }),
    }),
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { db: db as any, marked }
}

beforeEach(() => {
  sendMail.mockClear()
  bounced.clear()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('checkBackInStockAndNotify', () => {
  it('only emails for products that are in stock and shown on the storefront', async () => {
    const { db, marked } = fakeDb([
      { id: 'shown', product: product({}) },
      { id: 'hidden', product: product({ manually_hidden: true }) },
      { id: 'inactive', product: product({ is_active: false }) },
      { id: 'soldout', product: product({ stock_qty: 0 }) },
      { id: 'gone', product: null },
    ])
    expect(await checkBackInStockAndNotify(db)).toEqual({ notified: 1 })
    expect(sendMail).toHaveBeenCalledOnce()
    // the rest stay pending, so they're emailed once shown and in stock
    expect(marked).toEqual(['shown'])
  })

  it('says how many only when it is a real quantity, never a placeholder 1000', async () => {
    const { db } = fakeDb([{ id: 'real', product: product({ stock_qty: 24 }) }, { id: 'ph', product: product({ stock_qty: 1000 }) }])
    await checkBackInStockAndNotify(db)
    const texts = sendMail.mock.calls.map((c) => (c as unknown as [{ text: string }])[0].text)
    expect(texts[0]).toContain('is back in stock with 24 units available.')
    expect(texts[1]).toContain('is back in stock.')
    expect(texts[1]).not.toContain('1000')
  })

  it('links to the product on the live site domain', async () => {
    const { db } = fakeDb([{ id: 'shown', product: product({}) }])
    await checkBackInStockAndNotify(db)
    const { text } = (sendMail.mock.calls[0] as unknown as [{ text: string }])[0]
    expect(text).toContain('Shop now: https://lyusa.app/product/p-shown')
    expect(text).not.toContain('vercel.app')
  })

  it('an address that bounced before: closed without an email (not retried every run)', async () => {
    bounced.add('shown@example.com')
    const { db, marked } = fakeDb([{ id: 'shown', product: product({}) }])
    expect(await checkBackInStockAndNotify(db)).toEqual({ notified: 0 })
    expect(sendMail).not.toHaveBeenCalled()
    expect(marked).toEqual(['shown'])
  })
})
