import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
const { default: NameReviewTable, bulkRenamable } = await import('../components/admin/NameReviewTable')

const row = (id: string, o: Record<string, unknown> = {}) => ({
  id, batch: 'b', sku: `SKU${id}`, problem: 'Spelling', reason: 'r',
  current_name: `Turlte ${id} - 12/pk 8bx/cs cs.96`, suggested_name: `Turtle ${id} - 12/pk 8bx/cs cs.96`,
  status: 'pending', decided_name: null, result: null,
  product: { id: `p${id}`, name: `Turlte ${id} - 12/pk 8bx/cs cs.96` },
  ...o,
})

describe('NameReviewTable bulk', () => {
  const rows = [
    row('1'),
    row('2', { suggested_name: null }),
    row('3', { product: { id: 'p3', name: 'Renamed since - 12/pk 8bx/cs cs.96' } }),
    row('4', { status: 'skipped' }),
    row('5'),
  ]

  it('only pending rows with a suggestion and an unchanged name can go in bulk', () => {
    expect(rows.filter((r) => bulkRenamable(r as never)).map((r) => r.id)).toEqual(['1', '5'])
  })

  it('renders a checkbox for each of those, and Select all', () => {
    const html = renderToStaticMarkup(createElement(NameReviewTable, { rows: rows as never }))
    expect(html.match(/type="checkbox"/g)?.length).toBe(2)
    expect(html).toContain('Select all 2 shown')
  })
})
