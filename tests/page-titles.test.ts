import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Every customer and rep page sets its own browser-tab title (2026-12-22
// walk-through: ~30 showed the site-wide default). Admin has its own test
// (tests/admin-tab-titles.test.ts). A page counts as titled when it exports
// metadata / generateMetadata, or its folder has a layout that does.

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? pages(p) : n === 'page.tsx' ? [p] : []
  })
}
const titled = (p: string) => {
  if (/export const metadata|export async function generateMetadata/.test(readFileSync(p, 'utf8'))) return true
  const layout = join(dirname(p), 'layout.tsx')
  return existsSync(layout) && /export const metadata/.test(readFileSync(layout, 'utf8'))
}
// Pages with nothing to title: a redirect, and the catalog home (the site default IS its title).
const EXEMPT = [join('app', '(catalog)', 'category', '[slug]', 'page.tsx')]

describe('page titles', () => {
  it('every rep page has a title, and rep pages use "<page> · Rep" + noindex', () => {
    expect(pages(join('app', 'rep')).filter((p) => !titled(p))).toEqual([])
    const layout = readFileSync(join('app', 'rep', 'layout.tsx'), 'utf8')
    expect(layout).toContain("template: '%s · Rep'")
    expect(layout).toMatch(/robots: \{ index: false/)
  })
  it('every customer-facing page has a title', () => {
    expect(pages(join('app', '(catalog)')).filter((p) => !EXEMPT.includes(p) && !titled(p))).toEqual([])
  })
})
