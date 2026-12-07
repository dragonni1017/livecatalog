// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import type { ComponentType } from 'react'
import { openEverything, render, unlabeledControls } from './helpers/form-labels-dom'

// Admin forms with no accessible name on a field, caught in a real render after
// opening every dialog / edit row. The jsx-a11y lint rule can't see labels whose
// text is a variable, and several of these forms only exist after a click.
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }))

const { default: ProductCreateButton } = await import('../components/admin/ProductCreateButton')
const { default: ProductEditButton } = await import('../components/admin/ProductEditButton')
const { default: StockAdjuster } = await import('../components/admin/StockAdjuster')
const { default: SkuBarcodeEditor } = await import('../components/admin/SkuBarcodeEditor')
const { default: CustomerTable } = await import('../app/admin/customers/CustomerTable')
const { default: AccountsTable } = await import('../components/admin/AccountsTable')
const { default: UsersTable } = await import('../components/admin/UsersTable')
const { default: SynonymManager } = await import('../app/admin/zero-results/SynonymManager')

const categories = [{ id: 'c1', name: 'Toys', slug: 'toys' }, { id: 'c2', name: 'Party', slug: 'party' }]
const now = '2026-12-04T00:00:00Z'

const cases: [string, ComponentType<never>, Record<string, unknown>, RegExp?][] = [
  ['ProductCreateButton', ProductCreateButton as ComponentType<never>, { categories }],
  ['ProductEditButton', ProductEditButton as ComponentType<never>, {
    id: 'prod-1', sku: 'ABC-1', barcode: '012345678905', name: 'Bubble Wand', description: 'd', imageUrl: 'https://x/1.jpg',
    imageUrls: ['https://x/2.jpg'], volumeTiers: [{ min_qty: 10, price_cents: 900 }], priceCents: 1000, unitType: 'case',
    categoryIds: ['c1'], categories,
  }],
  // Its opener is the stock count itself ("5 in stock").
  ['StockAdjuster', StockAdjuster as ComponentType<never>, { id: 'prod-1', name: 'Bubble Wand', stockQty: 5 }, /in stock$/],
  ['SkuBarcodeEditor', SkuBarcodeEditor as ComponentType<never>, { id: 'prod-1', sku: 'ABC-1', barcode: null }],
  ['CustomerTable', CustomerTable as ComponentType<never>, {
    initialCustomers: [{ id: 'cu1', email: 'buyer@example.com', name: 'Pat', company: 'Shop', discount_percent: 0, price_tier_code: null, notes: null, created_at: now, updated_at: now, order_count: 2 }],
    tiers: [{ code: 'w', label: 'Wholesale' }],
  }],
  ['AccountsTable', AccountsTable as ComponentType<never>, {
    initialAccounts: [
      { id: 'a1', email: 'boss@example.com', role: 'admin', created_at: now, last_sign_in_at: now, banned_until: null },
      { id: 'a2', email: 'rep@example.com', role: 'rep', created_at: now, last_sign_in_at: null, banned_until: null },
    ],
    loadError: false, currentUserId: 'a1',
  }],
  ['UsersTable', UsersTable as ComponentType<never>, {
    initialAccounts: [
      { id: 'u1', email: 'boss@example.com', role: 'admin', name: 'Boss', company: null, emailConfirmed: true, createdAt: now, lastSignInAt: now, bannedUntil: null },
      { id: 'u2', email: 'buyer@example.com', role: 'customer', name: null, company: 'Shop', emailConfirmed: true, createdAt: now, lastSignInAt: null, bannedUntil: null },
    ],
    loadError: false, currentUserId: 'u1',
  }],
  // Zero-result searches + synonym form; Edit opens an inline input.
  ['SynonymManager', SynonymManager as ComponentType<never>, {
    terms: [{ query: 'balloon', count: 12, lastSeen: 'Dec 1, 2026' }, { query: 'pipe cleaner', count: 3, lastSeen: 'Dec 2, 2026' }],
    initialSynonyms: [{ id: 's1', term: 'capybara', expands_to: ['bear'], note: null, created_by: null }],
    loadError: false,
  }],
]

beforeEach(() => {
  // Nothing may leave the test: any save/load call gets an empty success.
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })))
  vi.stubGlobal('confirm', () => false)
  vi.stubGlobal('prompt', () => null)
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('admin forms: every field has a name', () => {
  for (const [name, Component, props, extraOpeners] of cases) {
    it(name, async () => {
      const { container, root } = await render(Component, props as never)
      const opened = await openEverything(container, extraOpeners)
      const fields = container.querySelectorAll('input, select, textarea').length
      expect(fields, `${name} rendered no fields (opened: ${opened.join(', ') || 'nothing'})`).toBeGreaterThan(0)
      expect(unlabeledControls(container)).toEqual([])
      await act(async () => root.unmount())
    })
  }
})
