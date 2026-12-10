// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { act } from 'react'
import { render, unlabeledControls } from './helpers/form-labels-dom'
import type { WaitingAccount } from '../lib/account-approvals'

// /admin/approvals search box (app/admin/approvals/ApprovalsTable.tsx).

const { default: ApprovalsTable } = await import('../app/admin/approvals/ApprovalsTable')

afterEach(() => { document.body.innerHTML = '' })

const acct = (email: string, name: string | null, company: string | null, phone: string | null = null): WaitingAccount => ({
  email, name, company, phone, signedUpAt: '2026-12-01T00:00:00Z', lastSignInAt: null, orderCount: 0, orderTotalCents: 0, erply: null, suggestedTier: null, suggestedTierWhy: null, suggestedRep: null,
})
const rows = [acct('pat@shop.com', 'Pat', 'Shop A', '559-010-0100'), acct('dragon.ni1017@gmail.com', 'Test', null), acct('lee@bee.com', 'Lee', 'Bee Gifts')]

async function type(container: HTMLElement, text: string) {
  const input = container.querySelector<HTMLInputElement>('#approvals-search')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const emailsShown = (c: HTMLElement) => [...c.querySelectorAll('tbody input[type="checkbox"][aria-label^="Select "]')].map((x) => x.getAttribute('aria-label')!.replace('Select ', ''))

describe('approvals search', () => {
  it('filters by name, company, email or phone as you type, case-insensitively', async () => {
    const { container } = await render(ApprovalsTable, { initial: rows, tiers: [{ code: 'wholesale', label: 'Wholesale' }], reps: [] })
    expect(unlabeledControls(container)).toEqual([])
    expect(emailsShown(container)).toHaveLength(3)
    await type(container, 'DRAGON')
    expect(emailsShown(container)).toEqual(['dragon.ni1017@gmail.com'])
    expect(container.textContent).toContain('showing 1 matching “DRAGON”')
    await type(container, 'bee')
    expect(emailsShown(container)).toEqual(['lee@bee.com'])
    await type(container, '0100')
    expect(emailsShown(container)).toEqual(['pat@shop.com'])
    await type(container, '')
    expect(emailsShown(container)).toHaveLength(3)
  })

  it('says so when nothing matches', async () => {
    const { container } = await render(ApprovalsTable, { initial: rows, tiers: [], reps: [] })
    await type(container, 'nobody here')
    expect(emailsShown(container)).toEqual([])
    expect(container.textContent).toContain('No account matches “nobody here”.')
  })

  it('a selection hidden by the search is not counted or approved', async () => {
    const { container } = await render(ApprovalsTable, { initial: rows, tiers: [{ code: 'wholesale', label: 'Wholesale' }], reps: [] })
    await act(async () => { container.querySelector<HTMLInputElement>('[aria-label="Select pat@shop.com"]')!.click() })
    expect(container.textContent).toContain('1 selected:')
    await type(container, 'dragon')
    expect(container.textContent).toContain('0 selected:')
  })
})
