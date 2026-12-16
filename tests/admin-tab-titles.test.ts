import { describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('@/lib/supabase', () => ({ getAdminClient: () => ({}) }))
const { orderTitle } = await import('../lib/admin-order-title')

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? pages(p) : n === 'page.tsx' ? [p] : []
  })
}

describe('admin tab titles', () => {
  it('the admin layout sets "<page> · Admin" and keeps admin out of search engines', () => {
    const s = readFileSync('app/admin/layout.tsx', 'utf8')
    expect(s).toContain("template: '%s · Admin'")
    expect(s).toMatch(/robots: \{ index: false/)
  })

  // A new admin page without a title shows the bare "Admin · L & Y USA" tab.
  it('every admin page sets its own title (page, generateMetadata or its own layout)', () => {
    const missing = pages('app/admin').filter((p) => {
      const own = /export const metadata|export async function generateMetadata/.test(readFileSync(p, 'utf8'))
      const layout = join(p, '..', 'layout.tsx')
      return !own && !(existsSync(layout) && /export const metadata/.test(readFileSync(layout, 'utf8')))
    })
    expect(missing).toEqual([])
  })

  it('order pages: order number, with the page kind in front', () => {
    expect(orderTitle('', 'ORD-2026-0055')).toBe('ORD-2026-0055')
    expect(orderTitle('Packing slip', 'ORD-2026-0055')).toBe('Packing slip ORD-2026-0055')
    expect(orderTitle('Pick', null)).toBe('Pick Order')
  })
})
