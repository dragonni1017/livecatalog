import * as XLSX from 'xlsx'
import type { PlanProduct, PlanSession } from '@/lib/count-plan'
import { sessionMinutes, sharePct } from '@/lib/count-plan'

// The count plan as a workbook to print for the floor
// (docs/COUNT-PLANNER-PLAN.md phase 3): an overview, then one sheet per
// session with a blank "Counted" column. Pure.

/** Excel sheet names: at most 31 characters, none of : \ / ? * [ ], unique. */
export function sheetName(index: number, label: string, used: Set<string>): string {
  const clean = label.replace(/[:\\/?*[\]]/g, ' ').replace(/\s*·\s*best sellers\s*/i, ' ').replace(/\s+/g, ' ').trim()
  const base = `${String(index + 1).padStart(2, '0')} ${clean}`.slice(0, 31).trim()
  let name = base
  for (let k = 2; used.has(name.toLowerCase()); k++) name = `${base.slice(0, 27)} (${k})`
  used.add(name.toLowerCase())
  return name
}

export function planXlsx(input: {
  sessions: PlanSession[]
  products: Map<string, PlanProduct>
  totalValue: number
  coverage: number
  paceSeconds: number | null
  /** e.g. 2026-12-22, printed on the overview. */
  day: string
}): Buffer {
  const wb = XLSX.utils.book_new()
  const used = new Set<string>(['overview'])
  const names = input.sessions.map((s, i) => sheetName(i, s.label, used))
  const minutes = (s: PlanSession) => sessionMinutes(s.productIds.length, input.paceSeconds)

  const overview = XLSX.utils.aoa_to_sheet([
    ['Count plan', input.day],
    ['Known stock now', `${Math.round(input.coverage * 100)}% of sales value`],
    ['Pace', input.paceSeconds != null ? `about ${Math.round(input.paceSeconds)} seconds a product (measured)` : 'not measured yet'],
    [],
    ['#', 'Session', 'Sheet', 'Products', 'Adds', 'Known after', 'Minutes'],
    ...input.sessions.map((s, i) => [
      i + 1, s.label, names[i], s.productIds.length, sharePct(s.valuePerDay, input.totalValue), `${Math.round(s.coverageAfter * 100)}%`, minutes(s) ?? '',
    ]),
  ])
  overview['!cols'] = [5, 40, 32, 10, 8, 12, 9].map((wch) => ({ wch }))
  XLSX.utils.book_append_sheet(wb, overview, 'Overview')

  input.sessions.forEach((s, i) => {
    const shelf = s.kind === 'shelf'
    const rows = s.productIds.map((id, j) => {
      const p = input.products.get(id)
      return [
        j + 1, p?.sku ?? id, p?.name ?? '', p?.category ?? '',
        p?.stock ?? '', p ? Math.round(p.ratePerDay * 10) / 10 : '', '',
      ]
    })
    const ws = XLSX.utils.aoa_to_sheet([
      [s.label, shelf ? 'Shelf check: write 0 if the shelf is empty, else what is there.' : 'Count every piece; write the total.'],
      [],
      ['#', 'SKU', 'Name', 'Category', 'Erply shows', 'Sells per day', 'Counted'],
      ...rows,
    ])
    ws['!cols'] = [5, 16, 48, 20, 11, 12, 12].map((wch) => ({ wch }))
    XLSX.utils.book_append_sheet(wb, ws, names[i])
  })
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
