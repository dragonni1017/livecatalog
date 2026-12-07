// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, useEffect } from 'react'
import { render, unlabeledControls } from './helpers/form-labels-dom'

// Quick Order's text box with units (lib/quick-order.ts): "A1 2cs" puts
// pieces = 2 x case size in the cart with unit 'case', like the Add button;
// a unit the product isn't sold by is reported and adds nothing.

vi.mock('next/navigation', () => ({ usePathname: () => '/quick-order', useRouter: () => ({ refresh: () => {}, push: () => {} }) }))

const { CartProvider, useCart } = await import('../lib/cart-context')
const { default: QuickOrder } = await import('../components/catalog/QuickOrder')

let seen: { sku: string; qty: number; unit?: string; unitSize?: number }[] = []
function Probe() {
  const { items } = useCart()
  useEffect(() => {
    seen = items.map((i) => ({ sku: i.sku, qty: i.qty, unit: i.unit, unitSize: i.unitSize }))
  }, [items])
  return null
}
function Harness() {
  return createElement(CartProvider, null, createElement(QuickOrder), createElement(Probe))
}

const products = [
  { id: 'p1', sku: 'A1', name: 'Glitter Bottle - 12/pk 10bx/cs cs.120', price_cents: 150, image_url: null, stock_qty: 1000 },
  { id: 'p2', sku: 'A2', name: 'Dragon Toy', price_cents: 900, image_url: null, stock_qty: 5 },
]

beforeEach(() => {
  window.localStorage.clear()
  seen = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => {
    if (String(url).includes('/api/products/lookup')) {
      const skus: string[] = JSON.parse(init?.body ?? '{}').skus ?? []
      return new Response(JSON.stringify({ products: products.filter((p) => skus.includes(p.sku)) }), { headers: { 'Content-Type': 'application/json' } })
    }
    return new Response('{}', { headers: { 'Content-Type': 'application/json' } })
  }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function typeAndAdd(container: HTMLElement, text: string) {
  const box = container.querySelector('textarea#quick-order-skus') as HTMLTextAreaElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const add = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Add all to cart'))!
  await act(async () => { add.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
}

describe('Quick Order units', () => {
  it('"A1 2cs" adds 2 cases as pieces with the unit recorded', async () => {
    const { container, root } = await render(Harness, {})
    await typeAndAdd(container, 'A1 2cs')
    expect(seen).toEqual([{ sku: 'A1', qty: 240, unit: 'case', unitSize: 120 }])
    expect(container.textContent).toContain('Added 1 line to your cart.')
    await act(async () => root.unmount())
  })

  it('a unit the product is not sold by is reported and adds nothing', async () => {
    const { container, root } = await render(Harness, {})
    await typeAndAdd(container, 'A2 2cs')
    expect(seen).toEqual([])
    expect(container.textContent).toContain('Not added: A2 is sold by the piece only')
    await act(async () => root.unmount())
  })

  it('plain quantities still add pieces, alongside a pack line', async () => {
    const { container, root } = await render(Harness, {})
    await typeAndAdd(container, 'A2 3\nA1 2 packs')
    expect(seen).toEqual([
      { sku: 'A2', qty: 3, unit: 'pc', unitSize: 1 }, // same as the Add button for pieces
      { sku: 'A1', qty: 24, unit: 'pack', unitSize: 12 },
    ])
    await act(async () => root.unmount())
  })

  it('every field has a name', async () => {
    const { container, root } = await render(Harness, {})
    expect(unlabeledControls(container)).toEqual([])
    await act(async () => root.unmount())
  })
})
