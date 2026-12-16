import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'

const revalidatePath = vi.fn()
vi.mock('next/cache', () => ({ revalidatePath: (p: string) => revalidatePath(p) }))
const { refreshProductPage } = await import('../lib/product-page-cache')

describe('product page cache', () => {
  // Without generateStaticParams, Next renders /product/[id] on every request
  // and ignores `revalidate` (live 2026-12-16: no-store, cache MISS on every view).
  it('the product page keeps revalidate AND an (empty) generateStaticParams', () => {
    const src = readFileSync('app/(catalog)/product/[id]/page.tsx', 'utf8')
    expect(src).toMatch(/export const revalidate = \d+/)
    expect(src).toMatch(/export async function generateStaticParams\(\)\s*\{\s*return \[\]\s*\}/)
    // Reading the request would make the route dynamic again.
    expect(src).not.toMatch(/from 'next\/headers'/)
  })

  it('refreshProductPage clears that product\'s page', () => {
    refreshProductPage('prod-00001')
    expect(revalidatePath).toHaveBeenCalledWith('/product/prod-00001')
  })

  it('never throws outside a request', () => {
    revalidatePath.mockImplementationOnce(() => { throw new Error('static generation store missing') })
    expect(() => refreshProductPage('prod-00002')).not.toThrow()
  })

  it('admin edit and cleanup unhide both clear the page', () => {
    for (const f of ['app/admin/api/products/route.ts', 'app/admin/api/cleanup/unhide/route.ts']) {
      expect(readFileSync(f, 'utf8')).toContain('refreshProductPage(')
    }
  })
})
