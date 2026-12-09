import { describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// Every route that uses a shared limiter answers 429 when the limiter says no
// (now that hit() is async, a missing `await` would make every request pass:
// a Promise is truthy). The DB is a proxy that throws on any access, which
// also proves the 429 comes before any database work.

vi.mock('../lib/rate-limit', () => ({
  createRateLimiter: () => ({ hit: async () => false }),
  clientIp: () => '203.0.113.9',
}))
vi.mock('../lib/supabase', () => ({
  getAdminClient: () =>
    new Proxy({}, { get(_t, prop) { throw new Error(`DB touched: .${String(prop)}`) } }),
}))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => null }))

const post = (url: string, body: unknown) =>
  new NextRequest(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

describe('rate-limited routes answer 429', () => {
  it('/api/orders', async () => {
    const { POST } = await import('../app/api/orders/route')
    expect((await POST(post('http://x/api/orders', {}))).status).toBe(429)
  })
  it('/api/order-return (submit and photo prepare)', async () => {
    const { POST } = await import('../app/api/order-return/route')
    expect((await POST(post('http://x/api/order-return', { action: 'submit' }))).status).toBe(429)
    expect((await POST(post('http://x/api/order-return', { action: 'prepare' }))).status).toBe(429)
  })
  it('/api/credit-application', async () => {
    const { POST } = await import('../app/api/credit-application/route')
    expect((await POST(post('http://x/api/credit-application', {}))).status).toBe(429)
  })
  it('/api/newsletter', async () => {
    const { POST } = await import('../app/api/newsletter/route')
    expect((await POST(post('http://x/api/newsletter', { email: 'pat@shop.com' }))).status).toBe(429)
  })
  it('/api/prices', async () => {
    const { POST } = await import('../app/api/prices/route')
    expect((await POST(post('http://x/api/prices', { ids: ['p1'] }))).status).toBe(429)
  })
})
