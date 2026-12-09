// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act } from 'react'
import { render, unlabeledControls } from './helpers/form-labels-dom'
import { COMPARE_KEY } from '../lib/compare'

// The product page's Compare button and the product cards' Compare checkbox
// (components/catalog/CompareButton.tsx).

const { default: CompareButton, CompareCheckbox } = await import('../components/catalog/CompareButton')

const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const stored = () => JSON.parse(localStorage.getItem(COMPARE_KEY) ?? '[]')

beforeEach(() => localStorage.clear())
afterEach(() => { document.body.innerHTML = '' })

describe('CompareButton', () => {
  it('adds the product, links to the comparison, and takes it off again', async () => {
    localStorage.setItem(COMPARE_KEY, JSON.stringify(['prod-1']))
    const { container } = await render(CompareButton, { productId: 'prod-2' })
    const btn = container.querySelector('button')!
    expect(btn.textContent).toMatch(/^Compare$/)
    expect(btn.getAttribute('aria-pressed')).toBe('false')
    expect(unlabeledControls(container)).toEqual([])

    await click(btn)
    expect(stored()).toEqual(['prod-1', 'prod-2'])
    expect(btn.textContent).toMatch(/In comparison/)
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    const link = container.querySelector('a')!
    expect(link.getAttribute('href')).toBe('/compare?ids=prod-1,prod-2')
    expect(link.textContent).toMatch(/Compare 2 products/)

    await click(btn)
    expect(stored()).toEqual(['prod-1'])
    expect(btn.textContent).toMatch(/^Compare$/)
  })

  it('a full list says so and adds nothing', async () => {
    localStorage.setItem(COMPARE_KEY, JSON.stringify(['a', 'b', 'c', 'd']))
    const { container } = await render(CompareButton, { productId: 'prod-9' })
    await click(container.querySelector('button')!)
    expect(stored()).toEqual(['a', 'b', 'c', 'd'])
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(/up to 4 products/)
  })

  it('no list yet: no compare link', async () => {
    const { container } = await render(CompareButton, { productId: 'prod-2' })
    expect(container.querySelector('a')).toBeNull()
  })
})

describe('CompareCheckbox (product cards)', () => {
  it('ticks the product into the list, links to the comparison once there are two, and unticks', async () => {
    localStorage.setItem(COMPARE_KEY, JSON.stringify(['prod-1']))
    const { container } = await render(CompareCheckbox, { productId: 'prod-2', name: 'Pink Bow' })
    const box = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(box.getAttribute('aria-label')).toBe('Compare Pink Bow')
    expect(box.checked).toBe(false)
    expect(container.querySelector('a')).toBeNull()
    expect(unlabeledControls(container)).toEqual([])

    await click(box)
    expect(stored()).toEqual(['prod-1', 'prod-2'])
    expect(box.checked).toBe(true)
    const link = container.querySelector('a')!
    expect(link.getAttribute('href')).toBe('/compare?ids=prod-1,prod-2')
    expect(link.textContent).toMatch(/View 2/)

    await click(box)
    expect(stored()).toEqual(['prod-1'])
    expect(box.checked).toBe(false)
  })

  it('only one product ticked: no link yet', async () => {
    const { container } = await render(CompareCheckbox, { productId: 'prod-2', name: 'Pink Bow' })
    await click(container.querySelector('input')!)
    expect(stored()).toEqual(['prod-2'])
    expect(container.querySelector('a')).toBeNull()
  })

  it('a full list leaves the box unticked and says so', async () => {
    localStorage.setItem(COMPARE_KEY, JSON.stringify(['a', 'b', 'c', 'd']))
    const { container } = await render(CompareCheckbox, { productId: 'prod-9', name: 'Pink Bow' })
    const box = container.querySelector<HTMLInputElement>('input')!
    await click(box)
    expect(stored()).toEqual(['a', 'b', 'c', 'd'])
    expect(box.checked).toBe(false)
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(/Up to 4/)
  })
})
