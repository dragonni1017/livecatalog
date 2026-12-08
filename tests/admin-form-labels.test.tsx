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
// Admin accessibility scan, 2026-12-07: filters, per-row text boxes and bin rows
// had no names (axe select-name / label).
const { default: DescriptionReviewTable } = await import('../components/admin/DescriptionReviewTable')
const { default: NameReviewTable } = await import('../components/admin/NameReviewTable')
const { default: CaseCountReviewTable } = await import('../components/admin/CaseCountReviewTable')
const { default: OwnerQuestionCards } = await import('../components/admin/OwnerQuestionCards')
const { default: PriceReviewTable } = await import('../components/admin/PriceReviewTable')
const { default: BinCapacityManager } = await import('../components/admin/BinCapacityManager')
const { default: BinCapacityCalculator } = await import('../components/admin/BinCapacityCalculator')
const { default: OrderOwnerControl } = await import('../components/admin/OrderOwnerControl')
const { default: OrderDismissControls } = await import('../components/admin/OrderDismissControls')
const { default: CleanupRowEditor } = await import('../components/admin/CleanupRowEditor')
const { default: CleanupNameFix } = await import('../components/admin/CleanupNameFix')
const { default: SynonymManager } = await import('../app/admin/zero-results/SynonymManager')
const { default: ApprovalsTable } = await import('../app/admin/approvals/ApprovalsTable')
const { default: SavedOrdersTable } = await import('../app/admin/saved-orders/SavedOrdersTable')
const { default: CustomerRepTable } = await import('../app/admin/customer-reps/CustomerRepTable')
const { default: RepInitialsPanel } = await import('../app/admin/customer-reps/RepInitialsPanel')
const { default: SuggestionsTable } = await import('../app/admin/customer-info/SuggestionsTable')
const { default: SuggestCustomerInfo } = await import('../components/rep/SuggestCustomerInfo')
const { default: LogCall } = await import('../components/LogCall')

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
  ['DescriptionReviewTable', DescriptionReviewTable as ComponentType<never>, {
    rows: [{ id: 'd1', batch: 'b', sku: 'SKU1', proposed: 'Desc', problem: 'a note', status: 'pending', decided_description: null,
      product: { id: 'p1', name: 'Name 1', description: null, image_url: null, manually_hidden: false } }],
  }],
  ['NameReviewTable', NameReviewTable as ComponentType<never>, {
    rows: [{ id: 'n1', batch: 'b', sku: 'SKU1', problem: 'Spelling', reason: 'r', current_name: 'Turlte - 12/pk 8bx/cs cs.96',
      suggested_name: 'Turtle - 12/pk 8bx/cs cs.96', status: 'pending', decided_name: null, result: null,
      product: { id: 'p1', name: 'Turlte - 12/pk 8bx/cs cs.96' } }],
  }],
  ['CaseCountReviewTable', CaseCountReviewTable as ComponentType<never>, {
    rows: [{ id: 'c1', batch: 'b', sku: 'SKU1', current_name: 'Bear - 12/pk 20bx/cs cs.240', current_case_pieces: 240,
      evidence: [{ source: 'QuickBooks', count: 180, detail: 'd' }], reason: 'r', status: 'pending', decided_name: null, result: null,
      product: { id: 'p1', name: 'Bear - 12/pk 20bx/cs cs.240', sold_by: 'piece', manually_hidden: false } }],
  }],
  ['OwnerQuestionCards', OwnerQuestionCards as ComponentType<never>, {
    rows: [{ id: 'o1', sku: 'SKU1', kind: 'Name typo', question: 'q', detail: 'd', answer: null, status: 'open', answered_by: null,
      answered_at: null, product: { id: 'p1', name: 'Turlte - 12/pk', manually_hidden: false, price_cents: 100, stock_qty: 5 }, thumb: null }],
  }],
  ['PriceReviewTable', PriceReviewTable as ComponentType<never>, {
    rows: [{ id: 'r1', batch: 'b', sku: 'SKU1', grp: 'g', note: '', reason: 'r', file_cents: 100, website_cents: 120, suggested_cents: 110,
      status: 'pending', decided_cents: null, decided_at: null, product: { id: 'p1', name: 'Name', stock_qty: 5, price_cents: 120, held_price_cents: null } }],
  }],
  ['BinCapacityManager', BinCapacityManager as ComponentType<never>, {
    binTypes: [{ id: 't1', name: 'Level 1 (floor)', length_in: 40, width_in: 40, height_in: 50, max_weight_lb: 2000, notes: null, binCount: 1 }],
    bins: [{ id: 'b1', code: 'A-01', status: 'ACTIVE', bin_type_id: null, erply_warehouse_id: 1 }],
  }],
  ['BinCapacityCalculator', BinCapacityCalculator as ComponentType<never>, {}],
  ['OrderOwnerControl', OrderOwnerControl as ComponentType<never>, { id: 'o1', owner: null, reps: ['ann@ly-usa.com'] }],
  ['OrderDismissControls', OrderDismissControls as ComponentType<never>, { id: 'o1', dismissedAt: null, dismissedReason: null, blocker: null }],
  ['CleanupRowEditor (category)', CleanupRowEditor as ComponentType<never>, { id: 'p1', mode: 'category', description: '', categories }],
  ['CleanupRowEditor (description)', CleanupRowEditor as ComponentType<never>, { id: 'p1', mode: 'description', description: 'd', categories }],
  ['CleanupNameFix', CleanupNameFix as ComponentType<never>, { sku: 'SKU1', currentName: 'Turlte', suggestion: 'Turtle' }],
  // Zero-result searches + synonym form; Edit opens an inline input.
  ['SynonymManager', SynonymManager as ComponentType<never>, {
    terms: [{ query: 'balloon', count: 12, lastSeen: 'Dec 1, 2026' }, { query: 'pipe cleaner', count: 3, lastSeen: 'Dec 2, 2026' }],
    initialSynonyms: [{ id: 's1', term: 'capybara', expands_to: ['bear'], note: null, created_by: null }],
    loadError: false,
  }],
  // New accounts waiting for approval: per-row tier/rep/email + bulk bar.
  ['ApprovalsTable', ApprovalsTable as ComponentType<never>, {
    initial: [{
      email: 'new@example.com', name: 'Pat', company: 'Shop', phone: null, signedUpAt: '2026-12-01', lastSignInAt: null,
      orderCount: 1, orderTotalCents: 5000, erply: { label: 'Shop LLC', customerId: 1, group: 'Wholesale', confidence: 'GOOD', why: 'same company name' },
      suggestedTier: 'wholesale', suggestedTierWhy: 'GOOD match', suggestedRep: null,
    }],
    tiers: [{ code: 'wholesale', label: 'Wholesale' }, { code: 'retail', label: 'Retail' }],
    reps: ['ann@ly-usa.com'],
  }],
  // Saved orders (migration 0102): filters by who saved them and search.
  ['SavedOrdersTable', SavedOrdersTable as ComponentType<never>, {
    initial: [{
      id: '00000000-0000-0000-0000-000000000001', owner_email: 'rep@example.com', owner_role: 'rep', label: 'Shop order',
      customer_email: 'buyer@example.com', company: 'Shop', item_count: 3, created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-02T00:00:00Z', submitted_at: null, submitted_reference: null,
    }],
  }],
  ['CustomerRepTable', CustomerRepTable as ComponentType<never>, {
    rows: [
      { listId: '80000001-1', name: 'Shop', fullName: 'Shop Inc', email: 'buyer@example.com', phone: '555-0100', qbRep: 'AN', rep: 'ann@ly-usa.com', source: 'site', lastOrder: now, tier: 'wholesale' },
      { listId: '80000002-1', name: 'Store', fullName: 'Store', email: null, phone: null, qbRep: null, rep: null, source: null, lastOrder: null, tier: null },
    ],
    reps: ['ann@ly-usa.com'], disabled: false,
  }],
  ['RepInitialsPanel', RepInitialsPanel as ComponentType<never>, {
    summary: [{ initials: 'AN', customers: 12, repEmail: 'ann@ly-usa.com' }, { initials: 'BK', customers: 3, repEmail: null }],
    reps: ['ann@ly-usa.com'],
    suggestions: { BK: { repEmail: 'ann@ly-usa.com', why: 'initials fit the login name' } },
  }],
  // Customer info from reps (migration 0103): the office list and the rep's box.
  ['SuggestionsTable', SuggestionsTable as ComponentType<never>, {
    status: 'open',
    initial: [{
      id: '00000000-0000-4000-8000-000000000001', qb_customer_list_id: '80000001-1', customer_name: 'Shop', field: 'email', value: 'buyer@example.com',
      qb_value: null, suggested_by: 'ann@ly-usa.com', suggested_at: now, status: 'open', resolved_by: null, resolved_at: null, qbNow: null, inQuickBooks: false,
    }, {
      id: '00000000-0000-4000-8000-000000000002', qb_customer_list_id: '80000002-1', customer_name: 'Store', field: 'phone', value: '555-010-0100',
      qb_value: null, suggested_by: 'ann@ly-usa.com', suggested_at: now, status: 'open', resolved_by: null, resolved_at: null, qbNow: '555-010-0100', inQuickBooks: true,
    }],
  }],
  ['SuggestCustomerInfo', SuggestCustomerInfo as ComponentType<never>, { listId: '80000001-1', current: { email: null, phone: '555-0100', company: null } }],
  // Follow-up calls (migration 0107), open so its fields are checked.
  ['LogCall', LogCall as ComponentType<never>, { endpoint: '/admin/api/followups', listId: '80000001-1', customerLabel: 'Shop', startOpen: true }],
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
