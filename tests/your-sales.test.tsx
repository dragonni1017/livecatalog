// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { render } from './helpers/form-labels-dom'
import { repSales, type InvoiceRow } from '../lib/rep-sales'

// Rep home "Your sales" panel (components/rep/YourSales.tsx).

const { default: YourSales } = await import('../components/rep/YourSales')

afterEach(() => { document.body.innerHTML = '' })

const I = (cust: string, date: string, dollars: number): InvoiceRow => ({ customer_list_id: cust, txn_date: date, subtotal_cents: dollars * 100 })

describe('YourSales', () => {
  it('shows the three totals with their comparisons, top customers and movers, linked', async () => {
    const sales = repSales(
      [I('a', '2026-12-02', 1200), I('a', '2026-11-03', 400), I('a', '2026-07-01', 100), I('b', '2026-11-20', 50), I('b', '2026-08-01', 300)],
      new Map([['a', 'Ace Gifts'], ['b', 'Bee Shop']]),
      new Date('2026-12-09T20:00:00Z'),
    )
    const { container } = await render(YourSales, { sales: { ...sales, asOf: '2026-12-08T19:53:00Z' } })
    const text = container.textContent ?? ''
    expect(text).toContain('Your sales')
    expect(text).toContain('$1,200This month so far+200% vs same days last month ($400)')
    expect(text).toContain('Last 12 months')
    expect(text).toContain('as of the pull on Dec 8')
    const list = (label: string) => [...container.querySelectorAll(`[aria-label="${label}"] a`)].map((a) => [a.textContent, a.getAttribute('href')])
    expect(list('Top customers in the last 90 days')).toEqual([['Ace Gifts', '/rep/customers/a'], ['Bee Shop', '/rep/customers/b']])
    expect(list('Customers buying more')).toEqual([['Ace Gifts', '/rep/customers/a']])
    expect(list('Customers buying less')).toEqual([['Bee Shop', '/rep/customers/b']])
  })

  it('no comparison number when there was nothing before', async () => {
    const sales = repSales([I('a', '2026-12-02', 10)], new Map(), new Date('2026-12-09T20:00:00Z'))
    const { container } = await render(YourSales, { sales: { ...sales, asOf: null } })
    expect(container.textContent).toContain('none before vs same days last month ($0)')
    expect(container.textContent).not.toContain('as of the pull')
  })
})
