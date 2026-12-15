// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, Fragment } from 'react'
import { render } from './helpers/form-labels-dom'

// GatedPrice + lib/use-gated-prices.ts while "Show prices only to approved
// customers" is on (migration 0093): what each visitor sees, and that a page
// of cards costs one /api/prices request (none for a guest).

vi.mock('next/navigation', () => ({ usePathname: () => '/product/p1', useRouter: () => ({ refresh: () => {} }) }))

let fetchMock: ReturnType<typeof vi.fn>
let answer: { audience: string; prices: Record<string, unknown> }

async function freshModule() {
  vi.resetModules() // the price store is module-level: start each test clean
  return (await import('../components/catalog/GatedPrice')).default
}

beforeEach(() => {
  answer = { audience: 'priced', prices: {} }
  fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
    const ids: string[] = JSON.parse(init.body).ids
    const prices = Object.fromEntries(ids.filter((id) => answer.prices[id]).map((id) => [id, answer.prices[id]]))
    return new Response(JSON.stringify({ audience: answer.audience, prices }), { headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  document.cookie = 'sb-test-auth-token=; max-age=0; path=/'
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  document.cookie = 'sb-test-auth-token=; max-age=0; path=/'
})

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)) })

describe('GatedPrice', () => {
  it('a guest (no sign-in cookie) gets "Sign in for pricing" with no request at all', async () => {
    const GatedPrice = await freshModule()
    const { container } = await render(GatedPrice, { productId: 'p1', tiers: [] })
    await settle()
    const link = container.querySelector('a')
    expect(link?.textContent).toBe('Sign in for pricing')
    expect(link?.getAttribute('href')).toBe('/login?from=%2Fproduct%2Fp1')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(container.textContent).not.toMatch(/\$/)
  })

  it('a priced customer sees prices, one request for a whole page of cards', async () => {
    document.cookie = 'sb-test-auth-token=base64-x; path=/'
    answer = { audience: 'priced', prices: { p1: { price_cents: 1200, case_price_cents: null, volume_tiers: null }, p2: { price_cents: 850, case_price_cents: null, volume_tiers: null } } }
    const GatedPrice = await freshModule()
    const Page = () => createElement(Fragment, null,
      createElement(GatedPrice, { productId: 'p1', tiers: [] }),
      createElement(GatedPrice, { productId: 'p2', tiers: [] }),
      createElement(GatedPrice, { productId: 'p3', tiers: [] }))
    const { container } = await render(Page, {})
    await settle()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body).ids).toEqual(['p1', 'p2', 'p3'])
    expect(container.textContent).toContain('$12.00')
    expect(container.textContent).toContain('$8.50')
  })

  it('a signed-in customer without a tier is told how to get pricing', async () => {
    document.cookie = 'sb-test-auth-token=base64-x; path=/'
    answer = { audience: 'no-tier', prices: {} }
    const GatedPrice = await freshModule()
    const { container } = await render(GatedPrice, { productId: 'p1', tiers: [] })
    await settle()
    expect(container.textContent).toBe('Pricing available once your account is approved — contact us')
  })

  it('shows a loading placeholder, not a price, until the answer arrives', async () => {
    document.cookie = 'sb-test-auth-token=base64-x; path=/'
    // Hold the request open: otherwise it can answer inside render()'s act()
    // and the loading state is already gone (flaky).
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const real = fetchMock.getMockImplementation() as (url: string, init: { body: string }) => Promise<Response>
    fetchMock.mockImplementation(async (url: string, init: { body: string }) => { await held; return real(url, init) })
    const GatedPrice = await freshModule()
    const { container } = await render(GatedPrice, { productId: 'p1', tiers: [] })
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Loading price')
    release()
    await settle() // let the batched request finish against the stub before the test ends
  })
})

describe('the case price on a product card', () => {
  const TIERS = [{ code: 'wholesale', label: 'Wholesale', discount_percent: 50, case_multiplier: 1.2 }]
  const card = async (tierCookie: string | null, caseBreakSize: number | null) => {
    document.cookie = 'sb-test-auth-token=base64-x; path=/'
    document.cookie = tierCookie ? `rep_tier=${tierCookie}; path=/` : 'rep_tier=; max-age=0; path=/'
    // Retail $12.00, case $6.00 -> Wholesale $7.20.
    answer = { audience: 'priced', prices: { p1: { price_cents: 1200, case_price_cents: 600, volume_tiers: null } } }
    const GatedPrice = await freshModule()
    const { container } = await render(GatedPrice, { productId: 'p1', tiers: TIERS, caseBreakSize })
    await settle()
    document.cookie = 'rep_tier=; max-age=0; path=/'
    return container.textContent ?? ''
  }

  it('a Wholesale buyer: their price, then "Case of 12: $6.00/pc"', async () => {
    const text = await card('wholesale', 12)
    expect(text).toContain('$7.20')
    expect(text).toContain('Case of 12: $6.00/pc')
  })

  it('a retail buyer (no tier): no case line, tiered only', async () => {
    const text = await card(null, 12)
    expect(text).toContain('$12.00')
    expect(text).not.toContain('Case of')
  })

  it('no case line while case-break pricing is off on the server (no size)', async () => {
    expect(await card('wholesale', null)).not.toContain('Case of')
  })
})
