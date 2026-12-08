// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, useEffect, useState, type ReactNode } from 'react'
import { render, unlabeledControls } from './helpers/form-labels-dom'

// Save order on the cart and Resume on /saved-orders (migration 0102).

const nav = vi.hoisted(() => ({ pushed: [] as string[] }))
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ refresh: () => {}, push: (u: string) => nav.pushed.push(u) }) }))
const auth = vi.hoisted(() => ({ cookie: true }))
vi.mock('../lib/auth-session', () => ({ hasAuthCookie: () => auth.cookie, getBrowserSession: async () => null }))

const { CartProvider, useCart } = await import('../lib/cart-context')
const { default: SavedOrderControls } = await import('../components/catalog/SavedOrderControls')
const { default: SavedOrdersList } = await import('../components/catalog/SavedOrdersList')
const { LS_NOTES_DRAFT_KEY, LS_RESUME_KEY, LS_START_FOR_KEY, LS_WORKING_ON_KEY, startForContact } = await import('../lib/saved-orders')
const { default: StartOrderForCustomer } = await import('../components/rep/StartOrderForCustomer')
import type { SavedMode, WorkingOn } from '../components/catalog/SavedOrderControls'
import type { CartItem } from '../lib/types'

const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const button = (c: HTMLElement, text: RegExp) => [...c.querySelectorAll('button')].find((b) => text.test(b.textContent ?? '') || text.test(b.getAttribute('aria-label') ?? ''))!

type Call = { url: string; method: string; body: unknown }
let calls: Call[] = []
let responses: Record<string, { status: number; body: unknown }> = {}
beforeEach(() => {
  calls = []
  nav.pushed = []
  auth.cookie = true
  localStorage.clear()
  responses = { 'GET /api/saved-orders': { status: 200, body: { orders: [], role: 'rep' } } }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const r = responses[`${method} ${url}`] ?? { status: 200, body: { ok: true, id: 'new-id' } }
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } })
  }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const cartItems: CartItem[] = [
  { productId: 'p1', sku: 'A1', name: 'Glitter', priceCents: 80, qty: 240, imageUrl: null, unit: 'case', unitSize: 120 },
  { productId: 'p2', sku: 'B2', name: 'Ribbon', priceCents: 450, qty: 3, imageUrl: null, isCustomPrice: true },
]

let lastMode: SavedMode = 'checking'
let lastWorking: WorkingOn | null = null
function Controls({ items }: { items: CartItem[] }) {
  const [mode, setMode] = useState<SavedMode>('checking')
  const [working, setWorking] = useState<WorkingOn | null>(null)
  useEffect(() => { lastMode = mode; lastWorking = working }, [mode, working])
  return createElement(SavedOrderControls, {
    items,
    form: () => ({ contact: { name: 'Pat', email: 'pat@shop.com', company: 'Shop A', notes: 'back door', poNumber: 'PO-1' }, requiredShipDate: '2026-12-20', promoCode: 'SAVE10' }),
    workingOn: working,
    onWorkingOn: setWorking,
    mode,
    onMode: setMode,
    onDraftsMoved: () => {},
  })
}

describe('SavedOrderControls (cart)', () => {
  it('guest: no request, a "Sign in to save this order" link instead', async () => {
    auth.cookie = false
    const { container } = await render(Controls, { items: cartItems })
    await flush()
    expect(lastMode).toBe('guest')
    expect(calls).toEqual([])
    expect(container.querySelector('a[href="/login?from=/cart"]')?.textContent).toMatch(/Sign in to save this order/)
  })

  it('before the migration (503): renders nothing, so the old browser drafts stay in charge', async () => {
    responses['GET /api/saved-orders'] = { status: 503, body: { unavailable: true } }
    const { container } = await render(Controls, { items: cartItems })
    await flush()
    expect(lastMode).toBe('unavailable')
    expect(container.textContent).toBe('')
  })

  it('saves the whole cart and form, then shows "Working on" with Update', async () => {
    const { container } = await render(Controls, { items: cartItems })
    await flush()
    expect(lastMode).toBe('server')
    await click(button(container, /^Save order/))
    expect(unlabeledControls(container)).toEqual([])
    const label = container.querySelector('input:not([type])') as HTMLInputElement
    expect(label.value).toMatch(/^Shop A /)
    await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    await flush()
    const post = calls.find((c) => c.method === 'POST')!
    expect(post.url).toBe('/api/saved-orders')
    expect(post.body).toMatchObject({
      customerEmail: 'pat@shop.com', notes: 'back door', poNumber: 'PO-1', requiredShipDate: '2026-12-20', promoCode: 'SAVE10',
      items: [
        { product_id: 'p1', qty: 240, unit: 'case', custom_price_cents: null },
        { product_id: 'p2', qty: 3, unit: 'pc', custom_price_cents: 450 },
      ],
    })
    expect(lastWorking).toMatchObject({ id: 'new-id' })
    expect(container.textContent).toMatch(/Working on:/)
    await click(button(container, /Update saved order/))
    await flush()
    expect(calls.find((c) => c.method === 'PUT')?.url).toBe('/api/saved-orders/new-id')
  })

  it('offers once to move browser drafts to saved orders', async () => {
    localStorage.setItem('lyu_drafts', JSON.stringify({ 'Monday': cartItems }))
    const { container } = await render(Controls, { items: cartItems })
    await flush()
    await click(button(container, /Move to saved orders/))
    await flush()
    expect(calls.filter((c) => c.method === 'POST').map((c) => (c.body as { label: string }).label)).toEqual(['Monday'])
    expect(JSON.parse(localStorage.getItem('lyu_drafts')!)).toEqual({})
    expect(localStorage.getItem('lyu_drafts_move_offered')).toBe('1')
  })
})

let cartSeen: CartItem[] = []
function CartProbe() {
  const { items } = useCart()
  useEffect(() => { cartSeen = items }, [items])
  return null
}
function ListHarness(props: { children?: ReactNode }) {
  return createElement(CartProvider, null, createElement(SavedOrdersList, {
    initial: [{ id: 'o1', owner_email: 'rep@ly-usa.com', owner_role: 'rep', label: 'Shop A', customer_email: 'pat@shop.com', company: 'Shop A', item_count: 2, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', submitted_at: null, submitted_reference: null }],
    role: 'rep',
  }), createElement(CartProbe), props.children)
}

describe('SavedOrdersList (/saved-orders)', () => {
  it('Resume fills the cart (units, custom prices), hands the form to the cart, sets the rep tier and opens the cart', async () => {
    responses['GET /api/saved-orders/o1'] = {
      status: 200,
      body: {
        order: {
          id: 'o1', label: 'Shop A', customer_email: 'pat@shop.com', contact: { name: 'Pat' }, notes: 'n', po_number: 'PO-1',
          required_ship_date: '2026-12-20', tier_code: 'wholesale', promo_code: 'SAVE10',
          items: [
            { product_id: 'p1', qty: 240, unit: 'case', unit_size: 120, custom_price_cents: null, position: 0, available: true, product: { id: 'p1', sku: 'A1', name: 'Glitter', image_url: null } },
            { product_id: 'p2', qty: 3, unit: 'pc', unit_size: null, custom_price_cents: 450, position: 1, available: true, product: { id: 'p2', sku: 'B2', name: 'Ribbon', image_url: null } },
          ],
        },
      },
    }
    const { container } = await render(ListHarness, {})
    await flush()
    await click(button(container, /^Resume Shop A$/))
    await flush()
    expect(cartSeen.map((i) => [i.productId, i.qty, i.unit ?? 'pc', i.isCustomPrice ?? false, i.priceCents])).toEqual([
      ['p1', 240, 'case', false, 0],
      ['p2', 3, 'pc', true, 450],
    ])
    expect(JSON.parse(localStorage.getItem(LS_WORKING_ON_KEY)!)).toMatchObject({ id: 'o1', label: 'Shop A' })
    expect(JSON.parse(localStorage.getItem(LS_RESUME_KEY)!)).toMatchObject({ id: 'o1', poNumber: 'PO-1', promoCode: 'SAVE10', fresh: true })
    expect(document.cookie).toMatch(/rep_tier=wholesale/)
    expect(nav.pushed).toEqual(['/cart'])
  })

  it('with something already in the cart, asks to save it first (and the dialog is keyboard-reachable buttons)', async () => {
    localStorage.setItem('livecatalog_cart_v1', JSON.stringify(cartItems))
    const { container } = await render(ListHarness, {})
    await flush()
    await click(button(container, /^Resume Shop A$/))
    expect(container.querySelector('[role="alertdialog"]')?.textContent).toMatch(/Save the current cart first\?/)
    expect(calls.filter((c) => c.url.startsWith('/api/saved-orders/'))).toEqual([])
    expect(unlabeledControls(container)).toEqual([])
    responses['GET /api/saved-orders/o1'] = { status: 404, body: { error: 'Saved order not found.' } }
    await click(button(container, /^Save current cart, then resume$/))
    await flush()
    // Saved first, then the order is fetched; a failed fetch leaves the cart as it was.
    expect(calls.filter((c) => c.url.startsWith('/api/saved-orders')).map((c) => `${c.method} ${c.url}`)).toEqual(['POST /api/saved-orders', 'GET /api/saved-orders/o1'])
    expect(cartSeen.map((i) => i.productId)).toEqual(['p1', 'p2'])
    expect(container.textContent).toMatch(/Saved order not found/)
    expect(nav.pushed).toEqual([])
  })
})

describe('StartOrderForCustomer (/rep/customers/[listId])', () => {
  const start = startForContact({ name: 'Pat', company: 'Shop A', email: 'pat@shop.com', phone: '555-0100', rep: 'rep@ly-usa.com' })
  function StartHarness() {
    return createElement(CartProvider, null,
      createElement(StartOrderForCustomer, { customerLabel: 'Shop A', start, tierCode: 'wholesale' }),
      createElement(CartProbe))
  }

  it('empty cart: hands the customer to the checkout form, sets their tier and opens the catalog', async () => {
    localStorage.setItem(LS_WORKING_ON_KEY, JSON.stringify({ id: 'old', label: 'Old' }))
    localStorage.setItem(LS_NOTES_DRAFT_KEY, JSON.stringify({ notes: 'for someone else' }))
    const { container } = await render(StartHarness, {})
    await flush()
    await click(button(container, /^Start an order for Shop A$/))
    await flush()
    expect(JSON.parse(localStorage.getItem(LS_START_FOR_KEY)!).contact).toMatchObject({
      name: 'Pat', company: 'Shop A', email: 'pat@shop.com', phone: '555-0100', placedByRep: 'rep@ly-usa.com', shipAddress1: '', notes: '',
    })
    expect(localStorage.getItem(LS_WORKING_ON_KEY)).toBeNull()
    expect(localStorage.getItem(LS_NOTES_DRAFT_KEY)).toBeNull()
    expect(document.cookie).toMatch(/rep_tier=wholesale/)
    expect(nav.pushed).toEqual(['/'])
    expect(calls.filter((c) => c.url.startsWith('/api/saved-orders'))).toEqual([])
  })

  it('cart with items: asks first; "Save current cart, then start" saves it, then empties the cart', async () => {
    localStorage.setItem('livecatalog_cart_v1', JSON.stringify(cartItems))
    const { container } = await render(StartHarness, {})
    await flush()
    await click(button(container, /^Start an order for Shop A$/))
    expect(container.querySelector('[role="alertdialog"]')?.textContent).toMatch(/Save the current cart first\?/)
    expect(unlabeledControls(container)).toEqual([])
    expect(nav.pushed).toEqual([])
    await click(button(container, /^Save current cart, then start$/))
    await flush()
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /api/saved-orders'])
    expect((calls[0].body as { items: unknown[] }).items).toHaveLength(2)
    expect(cartSeen).toEqual([])
    expect(nav.pushed).toEqual(['/'])
  })

  it('a failed save keeps the cart and stays put', async () => {
    localStorage.setItem('livecatalog_cart_v1', JSON.stringify(cartItems))
    responses['POST /api/saved-orders'] = { status: 500, body: { error: 'Could not save.' } }
    const { container } = await render(StartHarness, {})
    await flush()
    await click(button(container, /^Start an order for Shop A$/))
    await click(button(container, /^Save current cart, then start$/))
    await flush()
    expect(cartSeen.map((i) => i.productId)).toEqual(['p1', 'p2'])
    expect(localStorage.getItem(LS_START_FOR_KEY)).toBeNull()
    expect(container.textContent).toMatch(/Could not save\./)
    expect(nav.pushed).toEqual([])
  })
})
