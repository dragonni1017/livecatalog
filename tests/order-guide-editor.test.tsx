// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, useEffect, type ReactNode } from 'react'
import { render, unlabeledControls } from './helpers/form-labels-dom'
import type { GuideItemView } from '@/lib/order-guide'

// The order guide editor (migration 0100): "Add all to cart" puts pieces + unit
// in the cart like the Add button and skips items no longer available.

const push = vi.fn()
vi.mock('next/navigation', () => ({ usePathname: () => '/account/order-guide', useRouter: () => ({ refresh: () => {}, push }) }))

const { CartProvider, useCart } = await import('../lib/cart-context')
const { default: OrderGuideEditor } = await import('../components/catalog/OrderGuideEditor')

let seen: { productId: string; qty: number; unit?: string; unitSize?: number }[] = []
function Probe() {
  const { items } = useCart()
  // Recorded in an effect, not during render (react-hooks purity rule).
  useEffect(() => { seen = items.map((i) => ({ productId: i.productId, qty: i.qty, unit: i.unit, unitSize: i.unitSize })) }, [items])
  return null
}
const Harness = ({ children }: { children: ReactNode }) => createElement(CartProvider, null, children, createElement(Probe))

const item = (id: string, name: string, o: Partial<GuideItemView> = {}): GuideItemView => ({
  product_id: id, qty: 240, unit: 'case', unit_size: 120, position: 0, note: null, available: true,
  product: { id, sku: `S-${id}`, name, image_url: null, stock_qty: 10, is_active: true, manually_hidden: false, price_cents: null, case_price_cents: null },
  ...o,
})
const items: GuideItemView[] = [
  item('p1', 'Bubble Wand - 12/pk 10bx/cs cs.120'),
  item('p2', 'Old Thing - 12/pk 10bx/cs cs.120', { available: false }),
  item('p3', 'Plush Bear - 1/pk 24bx/cs cs.24', { qty: 5, unit: 'pc', unit_size: null }),
]

beforeEach(() => { window.localStorage.clear(); seen = []; push.mockReset(); vi.stubGlobal('fetch', vi.fn(async () => new Response('{}'))) })
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = '' })

const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const button = (c: HTMLElement, text: string) => [...c.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!

describe('OrderGuideEditor', () => {
  it('Add all puts pieces + unit in the cart and skips unavailable items', async () => {
    const { container } = await render(Harness, { children: createElement(OrderGuideEditor, { initial: items, mode: 'customer', saveUrl: '/api/account/order-guide' }) })
    await click(button(container, 'Add all to cart'))
    expect(seen).toEqual([
      { productId: 'p1', qty: 240, unit: 'case', unitSize: 120 },
      { productId: 'p3', qty: 5, unit: undefined, unitSize: undefined },
    ])
    expect(push).toHaveBeenCalledWith('/cart')
    expect(container.textContent).toContain('No longer available')
  })

  it('shows the quantity in the chosen unit and every field has a name', async () => {
    const { container } = await render(Harness, { children: createElement(OrderGuideEditor, { initial: items, mode: 'customer', saveUrl: '/api/account/order-guide' }) })
    const qty = container.querySelector('input[aria-label^="Quantity of Bubble Wand"]') as HTMLInputElement
    expect(qty.value).toBe('2') // 240 pieces = 2 cases
    expect(unlabeledControls(container)).toEqual([])
  })

  it('staff mode has no cart buttons', async () => {
    const { container } = await render(Harness, { children: createElement(OrderGuideEditor, { initial: items, mode: 'staff', saveUrl: '/admin/api/customers/order-guide', email: 'buyer@shop.com' }) })
    expect([...container.querySelectorAll('button')].some((b) => /Add all|^Add$/.test(b.textContent ?? ''))).toBe(false)
  })
})
