import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import HomeHero from '../components/catalog/HomeHero'

// Homepage banner (components/catalog/HomeHero.tsx): a live product count,
// links that exist, and only claims the site makes elsewhere.
describe('HomeHero', () => {
  const html = renderToStaticMarkup(createElement(HomeHero, { productCount: 4321 }))

  it('shows the live product count, formatted', () => {
    expect(html).toContain('4,321 products')
  })

  it('links to new arrivals, the net-terms form and the phone', () => {
    expect(html).toContain('href="/new-arrivals"')
    expect(html).toContain('href="/credit-application"')
    expect(html).toContain('href="tel:6265524120"')
  })

  it('labels its heading and the reasons list', () => {
    expect(html).toContain('aria-labelledby="home-hero-h"')
    expect(html).toContain('id="home-hero-h"')
    expect(html).toContain('aria-label="Why order from L&amp;Y USA"')
  })

  it('makes no claims that need figures we do not have', () => {
    expect(html).not.toMatch(/years|since 19|since 20|trusted by|weekly/i)
  })
})
