import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
const { default: CaseCountReviewTable } = await import('../components/admin/CaseCountReviewTable')

const NAME = 'Bear Keychain - 12/pk 20bx/cs cs.240'
const row = (id: string, counts: (number | null)[], o: Record<string, unknown> = {}) => ({
  id, batch: 'b', sku: `SKU${id}`, current_name: NAME, current_case_pieces: 240,
  evidence: counts.map((count, i) => ({ source: `Source ${i}`, count, detail: 'd' })),
  reason: 'r', status: 'pending', decided_name: null, result: null,
  product: { id: `p${id}`, name: NAME, sold_by: 'piece', manually_hidden: false },
  ...o,
})

describe('CaseCountReviewTable', () => {
  const html = renderToStaticMarkup(createElement(CaseCountReviewTable, {
    rows: [
      row('1', [180, 180]),
      row('2', [180, 216]),
      row('3', [180], { product: { id: 'p3', name: 'Renamed since - 12/pk 10bx/cs cs.120', sold_by: 'piece', manually_hidden: false } }),
      row('4', [180], { status: 'approved', decided_name: 'x' }),
    ] as never,
  }))

  it('says where the sources agree and where they do not', () => {
    expect(html).toContain('2 sources agree: 180 per case')
    expect(html).toContain('Only one source: check before changing')
    expect(html).toContain('Sources disagree or give no usable count')
  })

  it('checkboxes only on pending rows whose name is unchanged since loading', () => {
    expect(html.match(/type="checkbox"/g)?.length).toBe(2)
    expect(html).toContain('Select all 2 shown')
  })
})
