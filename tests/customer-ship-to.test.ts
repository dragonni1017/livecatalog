import { describe, expect, it } from 'vitest'
import { MAX_SHIP_TO, mergeShipTo, type PastOrderShipTo } from '../lib/customer-ship-to'
import { startForContact } from '../lib/saved-orders'
import type { CustomerAddress } from '../lib/customer-addresses'

// A rep's "Start an order" carries the customer's ship-to options to the cart.

const saved = (id: string, address1: string, isDefault = false): CustomerAddress => ({
  id, label: null, address1, address2: null, city: 'Austin', state: 'TX', zip: '78701', is_default: isDefault,
})
const order = (ref: string, address1: string | null, extra: Partial<PastOrderShipTo> = {}): PastOrderShipTo => ({
  reference_code: ref, ship_address1: address1, ship_address2: null, ship_city: 'Austin', ship_state: 'TX', ship_zip: '78701', ...extra,
})

describe('mergeShipTo', () => {
  it('puts the saved default first, then other saved, then past orders newest first', () => {
    const out = mergeShipTo(
      [saved('a', '1 First St'), saved('b', '2 Second St', true)],
      [order('ORD-2', '9 Order Ave'), order('ORD-1', '8 Old Rd')],
    )
    expect(out.map((a) => a.id)).toEqual(['saved:b', 'saved:a', 'order:ORD-2', 'order:ORD-1'])
    expect(out[0].is_default).toBe(true)
    expect(out.filter((a) => a.is_default)).toHaveLength(1)
    expect(out[2]).toMatchObject({ label: 'Order ORD-2', address1: '9 Order Ave', is_default: false })
  })

  it('drops repeats (ignoring case and spacing) and incomplete order addresses', () => {
    const out = mergeShipTo(
      [saved('a', '1 First St')],
      [order('ORD-3', ' 1  first st '), order('ORD-2', '5 Main St', { ship_zip: '' }), order('ORD-1', null), order('ORD-0', '6 Elm St')],
    )
    expect(out.map((a) => a.id)).toEqual(['saved:a', 'order:ORD-0'])
  })

  it('caps the list', () => {
    const orders = Array.from({ length: MAX_SHIP_TO + 5 }, (_, i) => order(`ORD-${i}`, `${i} Main St`))
    expect(mergeShipTo([], orders)).toHaveLength(MAX_SHIP_TO)
  })

  it('no addresses: empty', () => {
    expect(mergeShipTo([], [])).toEqual([])
  })
})

describe('startForContact with ship-to options', () => {
  const who = { name: 'Pat', company: 'Shop A', email: 'pat@shop.com', phone: '555-0100', rep: 'rep@ly-usa.com' }

  it('prefills the first address and carries the list', () => {
    const addresses = mergeShipTo([], [order('ORD-1', '9 Order Ave', { ship_address2: 'Suite 4' })])
    const start = startForContact(who, addresses)
    expect(start.contact).toMatchObject({ shipAddress1: '9 Order Ave', shipAddress2: 'Suite 4', shipCity: 'Austin', shipState: 'TX', shipZip: '78701' })
    expect(start.addresses).toEqual(addresses)
  })

  it('without addresses: blank ship-to and no list', () => {
    const start = startForContact(who)
    expect(start.contact).toMatchObject({ shipAddress1: '', shipCity: '', shipZip: '' })
    expect(start).not.toHaveProperty('addresses')
  })
})
