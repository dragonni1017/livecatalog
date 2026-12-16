import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
const { default: DescriptionReviewTable } = await import('../components/admin/DescriptionReviewTable')

const row = (id: string, o: Record<string, unknown> = {}) => ({
  id, batch: 'b', sku: `SKU${id}`, proposed: `Desc ${id}`, problem: '', status: 'pending', decided_description: null,
  product: { id: `p${id}`, name: `Name ${id}`, description: null, image_url: `https://res.cloudinary.com/x/image/upload/SKU${id}`, manually_hidden: false },
  ...o,
})

describe('DescriptionReviewTable', () => {
  const html = renderToStaticMarkup(createElement(DescriptionReviewTable, {
    rows: [
      row('1', { product: { id: 'p1', name: 'Hidden one', description: null, image_url: null, manually_hidden: true } }),
      row('2'),
      row('3', { problem: 'Label says 12/bag vs the name 240/pk' }),
      row('4', { status: 'approved', decided_description: 'done' }),
    ] as never,
  }))

  it('offers Approve all for the rows without a note, and Select all for those shown', () => {
    expect(html).toContain('Approve all 2 shown without a note')
    expect(html).toContain('Select all 3 shown')
  })

  it('a checkbox per pending row; resized thumbnails', () => {
    expect(html.match(/type="checkbox"/g)?.length).toBe(3)
    expect(html).toContain('/image/upload/f_auto,q_auto,w_400,c_limit/SKU2')
  })

  it('products on the website come before hidden ones', () => {
    expect(html.indexOf('SKU2')).toBeLessThan(html.indexOf('SKU1'))
    expect(html.indexOf('SKU3')).toBeLessThan(html.indexOf('SKU1'))
  })
})

describe('DescriptionReviewTable: long queues', () => {
  // 120 pending rows: 50 drawn, bulk tools count only those, a Show more button for the rest.
  const html = renderToStaticMarkup(createElement(DescriptionReviewTable, {
    rows: Array.from({ length: 120 }, (_, i) => row(String(i + 1))) as never,
  }))
  it('draws 50 rows at a time, with Show more for the rest', () => {
    expect(html.match(/type="checkbox"/g)?.length).toBe(50)
    expect(html).toContain('Show 50 more (70 left)')
    expect(html).toContain('To decide (120)')
  })
  it('bulk tools act on the rows drawn, not unseen ones', () => {
    expect(html).toContain('Select all 50 shown')
    expect(html).toContain('Approve all 50 shown without a note')
  })
})
