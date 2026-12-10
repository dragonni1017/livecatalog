import type { CheckItem } from '@/lib/order-checklist'

const ICON: Record<CheckItem['level'], { mark: string; cls: string; sr: string }> = {
  ok: { mark: '✓', cls: 'bg-green-100 text-green-800', sr: 'OK' },
  warn: { mark: '!', cls: 'bg-amber-100 text-amber-900', sr: 'Check' },
  info: { mark: 'i', cls: 'bg-gray-100 text-gray-700', sr: 'Note' },
}

/** Admin order page: lib/order-checklist.ts rows, shown before the order is converted. */
export default function OrderChecklist({ items }: { items: CheckItem[] }) {
  const flagged = items.filter((i) => i.level === 'warn').length
  return (
    <section aria-labelledby="checklist-h" className={`mb-6 rounded-xl border bg-white p-5 shadow-sm ${flagged ? 'border-amber-300' : 'border-gray-200'}`}>
      <h2 id="checklist-h" className="text-sm font-semibold uppercase tracking-wide text-gray-500">
        Before converting{flagged ? `: ${flagged} to check` : ': nothing flagged'}
      </h2>
      <ul className="mt-3 space-y-2">
        {items.map((i) => (
          <li key={i.key} className="flex gap-2.5 text-sm">
            <span aria-hidden="true" className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${ICON[i.level].cls}`}>
              {ICON[i.level].mark}
            </span>
            <span>
              <span className="sr-only">{ICON[i.level].sr}: </span>
              <span className={i.level === 'warn' ? 'font-semibold text-amber-900' : 'font-medium text-gray-900'}>{i.title}</span>
              {i.detail && <span className="block text-gray-600">{i.detail}</span>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
