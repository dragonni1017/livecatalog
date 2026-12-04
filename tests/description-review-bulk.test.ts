import { describe, expect, it } from 'vitest'
import { bulkApprovable } from '@/lib/description-review-bulk'

const row = (id: string, o: Partial<{ status: string; problem: string; product: unknown }> = {}) =>
  ({ id, status: 'pending', problem: '', product: { id: 'p' + id }, ...o })

describe('bulkApprovable', () => {
  it('takes pending rows without a note, not being edited, with a product', () => {
    const rows = [
      row('a'),
      row('b', { problem: 'Label says 12/bag vs the name 240/pk' }),
      row('c', { status: 'approved' }),
      row('d', { status: 'skipped' }),
      row('e', { product: null }),
      row('f'),
      row('g', { problem: '   ' }),
    ]
    expect(bulkApprovable(rows, new Set(['f'])).map((r) => r.id)).toEqual(['a', 'g'])
  })
})
