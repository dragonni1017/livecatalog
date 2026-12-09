// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act } from 'react'
import { render, unlabeledControls } from './helpers/form-labels-dom'
import { COMPARE_KEY } from '../lib/compare'

// The product page's Compare button (components/catalog/CompareButton.tsx).

const { default: CompareButton } = await import('../components/catalog/CompareButton')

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
