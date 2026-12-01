import { describe, expect, it } from 'vitest'
import { archiveErplyProduct, assertErplyProductId, saveErplyProductBarcode, saveErplyProductGroup, saveErplyProductName } from '@/lib/erply'

// saveProduct without a productID creates a new product in Erply (226 blank
// products on 2026-12-01). The savers must refuse before any request is made.
describe('Erply save helpers refuse a missing product id', () => {
  it('assertErplyProductId accepts only a positive whole number', () => {
    expect(() => assertErplyProductId(375)).not.toThrow()
    for (const bad of [undefined, null, 0, -1, 1.5, '375', NaN]) expect(() => assertErplyProductId(bad)).toThrow(/not an Erply productID/)
  })
  it('each saver throws on an undefined id before calling Erply', async () => {
    const id = undefined as unknown as number
    await expect(saveErplyProductGroup(id, 19)).rejects.toThrow(/not an Erply productID/)
    await expect(saveErplyProductName(id, 'x')).rejects.toThrow(/not an Erply productID/)
    await expect(saveErplyProductBarcode(id, '737879104606')).rejects.toThrow(/not an Erply productID/)
    await expect(archiveErplyProduct(id)).rejects.toThrow(/not an Erply productID/)
    await expect(saveErplyProductGroup(375, undefined as unknown as number)).rejects.toThrow(/not an Erply groupID/)
  })
})
