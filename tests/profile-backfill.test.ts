import { describe, expect, it } from 'vitest'
import { planProfiles, type BackfillOrder } from '@/lib/profile-backfill'

const reps = [{ id: 'r1', email: 'ann@ly-usa.com' }, { id: 'r2', email: 'bob@ly-usa.com' }]
const order = (email: string, created_at: string, o: Partial<BackfillOrder> = {}): BackfillOrder => ({
  customer_email: email, customer_name: 'From Order', customer_company: 'Order Co', created_at,
  placed_by_rep: null, rep_user_id: null, assigned_rep_email: null, ...o,
})
const erply = (email: string | null, group_name: string | null, o: Record<string, string | null> = {}) => ({ email, name: 'Erply Name', company: 'Erply Co', group_name, ...o })

describe('planProfiles', () => {
  it('copies the Erply group as the tier and the latest order owner as the rep', () => {
    const { create } = planProfiles({
      accounts: [{ email: 'Buyer@Shop.com', name: 'Pat', company: 'Shop' }],
      existingEmails: [],
      erply: [erply('buyer@shop.com', 'Distribution-Chain')],
      orders: [
        order('buyer@shop.com', '2026-10-01', { assigned_rep_email: 'bob@ly-usa.com' }),
        order('BUYER@shop.com', '2026-11-01', { assigned_rep_email: 'ann@ly-usa.com' }),
      ],
      reps,
    })
    expect(create).toEqual([{
      email: 'buyer@shop.com', name: 'Pat', company: 'Shop', price_tier_code: 'distribution_chain',
      assigned_rep_email: 'ann@ly-usa.com', tier_note: 'from Erply group Distribution-Chain', rep_note: 'owner of their latest order',
    }])
  })

  it('never touches existing profiles, and leaves staff accounts out', () => {
    const r = planProfiles({
      accounts: [{ email: 'has@shop.com' }, { email: 'ann@ly-usa.com', role: 'rep' }, { email: 'boss@ly-usa.com', role: 'admin' }],
      existingEmails: ['HAS@shop.com'],
      erply: [], orders: [], reps,
    })
    expect(r.create).toEqual([])
    expect(r.alreadyHaveProfile).toBe(1)
  })

  it('gives no tier when not in Erply, in a non-tier group, or when Erply records disagree', () => {
    const { create } = planProfiles({
      accounts: [{ email: 'a@x.com' }, { email: 'b@x.com' }, { email: 'c@x.com' }],
      existingEmails: [],
      erply: [erply('b@x.com', 'Default group'), erply('c@x.com', 'Wholesale'), erply('C@x.com', 'Retail')],
      orders: [], reps,
    })
    expect(create.map((p) => [p.email, p.price_tier_code, p.tier_note])).toEqual([
      ['a@x.com', null, 'not in Erply'],
      ['b@x.com', null, 'Erply group "Default group" is not a price tier'],
      ['c@x.com', null, 'Erply records disagree (Wholesale / Retail)'],
    ])
  })

  it('agreeing duplicate Erply records still give the tier', () => {
    const { create } = planProfiles({ accounts: [{ email: 'd@x.com' }], existingEmails: [], erply: [erply('d@x.com', 'Wholesale'), erply('d@x.com', 'Wholesale')], orders: [], reps })
    expect(create[0].price_tier_code).toBe('wholesale')
  })

  it('ignores Erply rows with several addresses in one field', () => {
    const { create } = planProfiles({ accounts: [{ email: 'e@x.com' }], existingEmails: [], erply: [erply('e@x.com; f@x.com', 'Wholesale')], orders: [], reps })
    expect(create[0].tier_note).toBe('not in Erply')
  })

  it('no rep when the latest order has none or that rep account is gone', () => {
    const { create } = planProfiles({
      accounts: [{ email: 'g@x.com' }, { email: 'h@x.com' }],
      existingEmails: [], erply: [],
      orders: [order('g@x.com', '2026-11-01', { assigned_rep_email: 'left@ly-usa.com' }), order('h@x.com', '2026-11-01')],
      reps,
    })
    expect(create.map((p) => [p.assigned_rep_email, p.rep_note])).toEqual([[null, 'latest order has no rep'], [null, 'latest order has no rep']])
  })

  it('fills name/company from the account, then Erply, then the latest order', () => {
    const { create } = planProfiles({
      accounts: [{ email: 'i@x.com' }, { email: 'j@x.com', name: ' ', company: null }],
      existingEmails: [],
      erply: [erply('i@x.com', 'Wholesale')],
      orders: [order('j@x.com', '2026-11-01')],
      reps,
    })
    expect(create.map((p) => [p.name, p.company])).toEqual([['Erply Name', 'Erply Co'], ['From Order', 'Order Co']])
  })
})
