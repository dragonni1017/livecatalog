import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
const { default: QbChangesTable } = await import('../components/admin/QbChangesTable')

const row = (id: string, o: Record<string, unknown> = {}) => ({
  id, sku: `SKU${id}`, kind: 'new_item', old_value: null, new_value: `Item ${id}`,
  old_case_cents: null, new_case_cents: null, status: 'pending', note: '', result: null,
  detected_at: '2026-12-16T00:00:00Z', product: null, ...o,
})

describe('QbChangesTable', () => {
  const html = renderToStaticMarkup(createElement(QbChangesTable, {
    rows: [row('1'), row('2'), row('3', { status: 'skipped' }), row('4', { status: 'flagged', note: 'n' })] as never,
    multipliers: { wholesale: 1.2 },
  }))

  it('ticks only the open rows on the tab, plus a select-all', () => {
    // "To decide" tab: the two pending rows and the header box.
    expect(html.match(/type="checkbox"/g)?.length).toBe(3)
    expect(html).toContain('Select SKU1')
    expect(html).toContain('Select all rows shown')
    expect(html).not.toContain('Select SKU3')
    expect(html).not.toContain('Select SKU4')
  })

  it('offers Skip selected, nothing ticked to start', () => {
    expect(html).toContain('Skip selected (0)')
  })
})
