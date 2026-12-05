// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, useEffect, type ReactNode } from 'react'
import { render, unlabeledControls } from './helpers/form-labels-dom'

// AddToCartButton's piece / pack / case choice (lib/order-units.ts): the
// stepper counts the chosen unit and the cart always gets pieces.

vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ refresh: () => {}, push: () => {} }) }))

const { CartProvider, useCart } = await import('../lib/cart-context')
const { default: AddToCartButton } = await import('../components/catalog/AddToCartButton')
const { unitSizes } = await import('../lib/order-units')

let seen: { qty: number; unit?: string; unitSize?: number }[] = []
function Probe() {
  const { items } = useCart()
  // Recorded in an effect, not during render (react-hooks purity rule).
  useEffect(() => {
    seen = items.map((i) => ({ qty: i.qty, unit: i.unit, unitSize: i.unitSize }))
  }, [items])
  return null
}
function Harness({ children }: { children: ReactNode }) {
  return createElement(CartProvider, null, children, createElement(Probe))
}

const product = { productId: 'p1', sku: 'A1', name: 'Glitter Bottle - 12/pk 10bx/cs', priceCents: 150, imageUrl: null, stockQty: 1000, caseCents: 75 }
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })

beforeEach(() => {
  window.localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
  seen = []
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function mount(name = product.name, variant: 'card' | 'detail' = 'card') {
  return render(Harness, {
    children: createElement(AddToCartButton, { product: { ...product, name }, unitSizes: unitSizes(name), variant }),
  })
}

describe('AddToCartButton units', () => {
  it('offers Pc / Pack / Case under a visible "Order by" label, Pack selected, every field named', async () => {
    const { container } = await mount()
    expect(container.querySelector('legend')?.textContent).toBe('Order by')
    const radios = [...container.querySelectorAll<HTMLInputElement>('input[type=radio]')]
    expect(radios.map((r) => r.value)).toEqual(['pc', 'pack', 'case'])
    expect(radios.find((r) => r.checked)?.value).toBe('pack')
    expect(unlabeledControls(container)).toEqual([])
  })

  it('Case x 2 puts 240 pieces in the cart, remembered as 2 cases', async () => {
    const { container } = await mount()
    await click(container.querySelector('input[value=case]')!)
    await click(container.querySelector('button[aria-label="Increase quantity"]')!)
    expect(container.textContent).toContain('= 240 pcs')
    await click(container.querySelector('button[aria-label^="Add"]')!)
    expect(seen).toEqual([{ qty: 240, unit: 'case', unitSize: 120 }])
  })

  it('Pack is the default: Add puts one pack (12 pieces)', async () => {
    const { container } = await mount()
    await click(container.querySelector('button[aria-label^="Add"]')!)
    expect(seen).toEqual([{ qty: 12, unit: 'pack', unitSize: 12 }])
  })

  it('adding again in another unit sums pieces and keeps a unit that fits', async () => {
    const { container } = await mount()
    await click(container.querySelector('input[value=case]')!)
    await click(container.querySelector('button[aria-label^="Add"]')!)
    await click(container.querySelector('input[value=pack]')!)
    await click(container.querySelector('button[aria-label^="Add"]')!)
    expect(seen).toEqual([{ qty: 132, unit: 'pack', unitSize: 12 }])
  })

  it('a piece-only product shows no unit choice and adds pieces', async () => {
    const { container } = await mount('Paper - 20/pk 50bx/cs cs.50')
    expect(container.querySelector('fieldset')).toBeNull()
    await click(container.querySelector('button[aria-label^="Add"]')!)
    expect(seen).toEqual([{ qty: 1, unit: 'pc', unitSize: 1 }])
  })

  it('the product page spells the sizes out', async () => {
    const { container } = await mount(product.name, 'detail')
    expect([...container.querySelectorAll('fieldset label')].map((l) => l.textContent)).toEqual(['Piece', 'Pack of 12', 'Case of 120'])
  })
})
