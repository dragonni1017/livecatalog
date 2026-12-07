import { describe, expect, it } from 'vitest'
import { matchSignupToErply } from '@/lib/signup-erply-match'
import { approvalEmail, buildApprovalQueue, type ApprovalOrder } from '@/lib/account-approvals'

const erply = [
  { customer_id: 1, email: 'buyer@rosesandmore.com', name: 'Pat Doe', company: 'Roses & More LLC', group_name: 'Wholesale' },
  { customer_id: 2, email: 'a@x.com; shared@gmail.com', name: 'Wax Museum', company: 'Hollywood Wax Museum', group_name: 'Wholesale' },
  { customer_id: 3, email: 'sam@ly-usa.com', name: 'Sam Staff', company: null, group_name: 'Wholesale' },
  { customer_id: 4, email: 'one@dollar.com', name: 'X', company: 'One Dollar Only Plus', group_name: 'Wholesale' },
  { customer_id: 5, email: 'exact@shop.com', name: 'Ex Act', company: 'Exact Shop', group_name: 'Distribution-Chain' },
  { customer_id: 6, email: 'other@gmail.com', name: 'Jane Q Smith', company: null, group_name: 'Retail' },
]

describe('matchSignupToErply', () => {
  it('same email inside a multi-address field is HIGH', () => {
    const m = matchSignupToErply({ email: 'shared@gmail.com' }, erply)[0]
    expect(m.erply.customer_id).toBe(2)
    expect(m.confidence).toBe('HIGH')
  })
  it('same company domain is HIGH; free mail and our own domain never count', () => {
    expect(matchSignupToErply({ email: 'owner@rosesandmore.com' }, erply)[0]).toMatchObject({ confidence: 'HIGH' })
    expect(matchSignupToErply({ email: 'someone@gmail.com' }, erply)).toEqual([])
    expect(matchSignupToErply({ email: 'newhire@ly-usa.com' }, erply)).toEqual([])
  })
  it('company names: same (after dropping LLC/&) is GOOD, similar is POSSIBLE', () => {
    expect(matchSignupToErply({ email: 'z@gmail.com', company: 'Roses and More' }, erply)[0]).toMatchObject({ confidence: 'GOOD' })
    const m = matchSignupToErply({ email: 'z@gmail.com', company: 'ONE DOLLAR ONLY' }, erply)[0]
    expect(m.erply.customer_id).toBe(4)
    expect(m.confidence).toBe('POSSIBLE')
  })
  it('person name needs every word', () => {
    expect(matchSignupToErply({ email: 'z@gmail.com', name: 'Jane Smith' }, erply)[0].erply.customer_id).toBe(6)
    expect(matchSignupToErply({ email: 'z@gmail.com', name: 'Jane Doe' }, erply)).toEqual([])
  })
})

const order = (email: string, o: Partial<ApprovalOrder> = {}): ApprovalOrder => ({
  customer_email: email, customer_name: 'From Order', customer_company: 'Order Co', customer_phone: '555-0100', subtotal_cents: 5000,
  created_at: '2026-11-01', placed_by_rep: null, rep_user_id: null, assigned_rep_email: null, ...o,
})
const reps = [{ id: 'r1', email: 'ann@ly-usa.com' }]
const active = ['retail', 'wholesale', 'distribution_chain', 'exclusive']

describe('buildApprovalQueue', () => {
  const base = {
    erply, reps, activeTierCodes: active,
    orders: [order('new@gmail.com', { assigned_rep_email: 'ann@ly-usa.com' }), order('new@gmail.com', { created_at: '2026-10-01', subtotal_cents: 1000 })],
  }
  it('lists customer accounts without a profile; leaves out staff and existing profiles', () => {
    const q = buildApprovalQueue({
      ...base,
      accounts: [
        { email: 'New@gmail.com', created_at: '2026-12-01' },
        { email: 'has@x.com', created_at: '2026-12-02' },
        { email: 'boss@ly-usa.com', role: 'admin' },
        { email: 'ann@ly-usa.com', role: 'rep' },
      ],
      profileEmails: ['HAS@x.com'],
    })
    expect(q.map((r) => r.email)).toEqual(['new@gmail.com'])
    expect(q[0]).toMatchObject({ orderCount: 2, orderTotalCents: 6000, phone: '555-0100', suggestedRep: 'ann@ly-usa.com', company: 'Order Co' })
  })
  it('suggests the tier from an exact Erply email first, else a HIGH/GOOD match; never from POSSIBLE', () => {
    const q = buildApprovalQueue({
      ...base,
      accounts: [
        { email: 'exact@shop.com' },
        { email: 'owner@rosesandmore.com' },
        { email: 'z@gmail.com', company: 'ONE DOLLAR ONLY' },
      ],
      profileEmails: [],
    })
    const by = Object.fromEntries(q.map((r) => [r.email, r]))
    expect(by['exact@shop.com'].suggestedTier).toBe('distribution_chain')
    expect(by['owner@rosesandmore.com'].suggestedTier).toBe('wholesale')
    expect(by['z@gmail.com'].suggestedTier).toBeNull()
    expect(by['z@gmail.com'].erply?.confidence).toBe('POSSIBLE')
  })
  it('drops a suggestion for a tier that is no longer active', () => {
    const q = buildApprovalQueue({ ...base, activeTierCodes: ['retail'], accounts: [{ email: 'owner@rosesandmore.com' }], profileEmails: [] })
    expect(q[0].suggestedTier).toBeNull()
  })
})

describe('approvalEmail', () => {
  it('names the tier, links to sign in, and has no prices', () => {
    const m = approvalEmail({ greeting: 'Pat', tierLabel: 'Wholesale' })
    expect(m.text).toContain('Wholesale pricing')
    expect(m.text).toContain('https://lyusa.app/login')
    expect(m.text).not.toMatch(/\$\d/)
  })
})
