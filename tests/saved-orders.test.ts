import { describe, expect, it } from 'vitest'
import {
  ageLabel, cartLinesFromSaved, payloadFromCart, resumePayload, roleOf,
  SAVED_ORDER_MAX_ITEMS, validateHeader, validateSavedItems, type SavedOrderFull,
} from '@/lib/saved-orders'

// Saved orders (migration 0102): what a save keeps, and what it refuses to trust.

const products = new Map([
  ['p1', { id: 'p1', name: 'Glitter Bottle - 12/pk 10bx/cs' }],
  ['p2', { id: 'p2', name: 'Plain Ribbon' }],
])

describe('roleOf', () => {
  it('reads app_metadata.role; anything else is a customer', () => {
    expect(roleOf({ app_metadata: { role: 'admin' } })).toBe('admin')
    expect(roleOf({ app_metadata: { role: 'rep' } })).toBe('rep')
    expect(roleOf({ app_metadata: { role: 'superuser' } })).toBe('customer')
    expect(roleOf({ app_metadata: {} })).toBe('customer')
    expect(roleOf(null)).toBe('customer')
  })
})

describe('validateHeader', () => {
  const body = {
    label: '  Shop A, Tuesday  ',
    customerEmail: 'Other@Shop.com',
    contact: { name: 'Pat', email: 'pat@shop.com', company: 'Shop A', shipCity: 'LA', evil: '<script>', poNumber: 'ignored here' },
    notes: 'Leave at back door',
    poNumber: 'PO-7',
    requiredShipDate: '2026-12-20',
    tierCode: 'wholesale',
    promoCode: 'save10',
  }

  it('keeps the whole form for staff, trimmed, and only known contact fields', () => {
    const r = validateHeader(body, { role: 'rep', ownerEmail: 'rep@ly-usa.com' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.header).toEqual({
      label: 'Shop A, Tuesday',
      customer_email: 'other@shop.com',
      contact: { name: 'Pat', email: 'pat@shop.com', company: 'Shop A', shipCity: 'LA' },
      notes: 'Leave at back door',
      po_number: 'PO-7',
      required_ship_date: '2026-12-20',
      tier_code: 'wholesale',
      promo_code: 'SAVE10',
    })
  })

  it("a customer's order is always for their own email and carries no tier", () => {
    const r = validateHeader(body, { role: 'customer', ownerEmail: 'Buyer@Shop.com' })
    expect(r.ok && r.header.customer_email).toBe('buyer@shop.com')
    expect(r.ok && r.header.tier_code).toBeNull()
  })

  it('needs a name, rejects a bad customer email, drops a bad date or tier', () => {
    expect(validateHeader({ ...body, label: '   ' }, { role: 'rep', ownerEmail: 'r@x.com' }).ok).toBe(false)
    expect(validateHeader({ ...body, customerEmail: 'not-an-email' }, { role: 'admin', ownerEmail: 'a@x.com' }).ok).toBe(false)
    const r = validateHeader({ ...body, requiredShipDate: 'next week', tierCode: "x'; drop" }, { role: 'rep', ownerEmail: 'r@x.com' })
    expect(r.ok && r.header.required_ship_date).toBeNull()
    expect(r.ok && r.header.tier_code).toBeNull()
  })

  it('caps the label at 80 characters', () => {
    const r = validateHeader({ ...body, label: 'x'.repeat(200) }, { role: 'rep', ownerEmail: 'r@x.com' })
    expect(r.ok && r.header.label.length).toBe(80)
  })
})

describe('validateSavedItems', () => {
  it('takes unit sizes from the product name, never from the client', () => {
    const r = validateSavedItems(
      [{ product_id: 'p1', qty: 120, unit: 'case', unit_size: 7 }, { product_id: 'p2', qty: 5, unit: 'case' }],
      products, { staff: false },
    )
    expect(r.ok && r.rows).toEqual([
      { product_id: 'p1', qty: 120, unit: 'case', unit_size: 120, custom_price_cents: null, position: 0 },
      // Plain Ribbon has no case size: pieces.
      { product_id: 'p2', qty: 5, unit: 'pc', unit_size: null, custom_price_cents: null, position: 1 },
    ])
  })

  it('a qty that is not a whole number of the unit falls back to pieces', () => {
    const r = validateSavedItems([{ product_id: 'p1', qty: 13, unit: 'pack' }], products, { staff: false })
    expect(r.ok && r.rows[0]).toMatchObject({ unit: 'pc', unit_size: null, qty: 13 })
  })

  it('keeps custom prices only for staff', () => {
    const input = [{ product_id: 'p2', qty: 2, custom_price_cents: 99 }]
    const staff = validateSavedItems(input, products, { staff: true })
    const customer = validateSavedItems(input, products, { staff: false })
    expect(staff.ok && staff.rows[0].custom_price_cents).toBe(99)
    expect(customer.ok && customer.rows[0].custom_price_cents).toBeNull()
    const bad = validateSavedItems([{ product_id: 'p2', qty: 2, custom_price_cents: -5 }], products, { staff: true })
    expect(bad.ok && bad.rows[0].custom_price_cents).toBeNull()
  })

  it('refuses empty, unknown products, bad quantities and too many lines', () => {
    expect(validateSavedItems([], products, { staff: false }).ok).toBe(false)
    expect(validateSavedItems('nope', products, { staff: false }).ok).toBe(false)
    expect(validateSavedItems([{ product_id: 'zz', qty: 1 }], products, { staff: false }).ok).toBe(false)
    expect(validateSavedItems([{ product_id: 'p2', qty: 1.5 }], products, { staff: false }).ok).toBe(false)
    expect(validateSavedItems([{ product_id: 'p2', qty: 0 }], products, { staff: false }).ok).toBe(false)
    const many = Array.from({ length: SAVED_ORDER_MAX_ITEMS + 1 }, () => ({ product_id: 'p2', qty: 1 }))
    expect(validateSavedItems(many, products, { staff: false }).ok).toBe(false)
  })

  it('the same product twice keeps the first', () => {
    const r = validateSavedItems([{ product_id: 'p2', qty: 1 }, { product_id: 'p2', qty: 9 }], products, { staff: false })
    expect(r.ok && r.rows.map((x) => x.qty)).toEqual([1])
  })
})

describe('cart round trip', () => {
  const order: SavedOrderFull = {
    id: 'o1', owner_email: 'rep@ly-usa.com', owner_role: 'rep', label: 'Shop A', customer_email: 'pat@shop.com', company: 'Shop A',
    item_count: 3, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', submitted_at: null, submitted_reference: null,
    contact: { name: 'Pat', shipZip: '90001' }, notes: 'n', po_number: 'PO-1', required_ship_date: '2026-12-20', tier_code: 'wholesale', promo_code: 'SAVE10',
    items: [
      { product_id: 'p1', qty: 240, unit: 'case', unit_size: 120, custom_price_cents: null, position: 0, available: true, product: { id: 'p1', sku: 'A1', name: 'Glitter', image_url: null } },
      { product_id: 'p2', qty: 3, unit: 'pc', unit_size: null, custom_price_cents: 450, position: 1, available: true, product: { id: 'p2', sku: 'B2', name: 'Ribbon', image_url: 'x.jpg' } },
      { product_id: 'p3', qty: 1, unit: 'pc', unit_size: null, custom_price_cents: null, position: 2, available: false, product: { id: 'p3', sku: 'C3', name: 'Gone', image_url: null } },
    ],
  }

  it('resume adds available lines with units and custom prices; the rest reprice', () => {
    expect(cartLinesFromSaved(order.items)).toEqual([
      { productId: 'p1', sku: 'A1', name: 'Glitter', priceCents: 0, imageUrl: null, qty: 240, unit: 'case', unitSize: 120 },
      { productId: 'p2', sku: 'B2', name: 'Ribbon', priceCents: 450, imageUrl: 'x.jpg', qty: 3, isCustomPrice: true },
    ])
    expect(resumePayload(order)).toMatchObject({ id: 'o1', label: 'Shop A', customerEmail: 'pat@shop.com', poNumber: 'PO-1', promoCode: 'SAVE10', skipped: 1 })
  })

  it('payloadFromCart sends custom prices only for custom-priced lines and splits notes/PO out of the contact', () => {
    const body = payloadFromCart(
      [
        { productId: 'p1', qty: 240, unit: 'case', priceCents: 80 },
        { productId: 'p2', qty: 3, priceCents: 450, isCustomPrice: true },
      ],
      { label: 'L', contact: { name: 'Pat', email: 'p@x.com', notes: 'N', poNumber: 'PO' }, requiredShipDate: '2026-12-20', promoCode: 'X', tierCode: 't' },
    )
    expect(body.items).toEqual([
      { product_id: 'p1', qty: 240, unit: 'case', custom_price_cents: null },
      { product_id: 'p2', qty: 3, unit: 'pc', custom_price_cents: 450 },
    ])
    expect(body.contact).toEqual({ name: 'Pat', email: 'p@x.com' })
    expect(body).toMatchObject({ notes: 'N', poNumber: 'PO', requiredShipDate: '2026-12-20', promoCode: 'X', tierCode: 't' })
  })
})

describe('ageLabel', () => {
  const now = Date.parse('2026-12-07T12:00:00Z')
  it('reads like a person would say it', () => {
    expect(ageLabel('2026-12-07T11:59:50Z', now)).toBe('just now')
    expect(ageLabel('2026-12-07T11:00:00Z', now)).toBe('1 hour ago')
    expect(ageLabel('2026-12-04T12:00:00Z', now)).toBe('3 days ago')
    expect(ageLabel('2026-06-07T12:00:00Z', now)).toBe('6 months ago')
  })
})
