'use client'

import { useMemo, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { COMPARE_CHANGED_EVENT, COMPARE_KEY, COMPARE_MAX, compareHref, parseCompare, readCompare, saveCompare, toggleId } from '@/lib/compare'

// localStorage as an external store (same as RecentlyViewed): the server and
// first paint see an empty list, then the browser's.
function subscribe(onChange: () => void) {
  window.addEventListener('storage', onChange)
  window.addEventListener(COMPARE_CHANGED_EVENT, onChange)
  return () => {
    window.removeEventListener('storage', onChange)
    window.removeEventListener(COMPARE_CHANGED_EVENT, onChange)
  }
}
function getSnapshot(): string {
  try {
    return localStorage.getItem(COMPARE_KEY) ?? '[]'
  } catch {
    return '[]'
  }
}
const getServerSnapshot = () => '[]'

/** Hook: the visitor's compare list (product ids). */
export function useCompareList(): string[] {
  const stored = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  return useMemo(() => parseCompare(stored), [stored])
}

/**
 * Product card: a small "Compare" checkbox. Once the product is in the list,
 * a link opens the comparison. A full list leaves the box unticked and says so.
 */
export function CompareCheckbox({ productId, name }: { productId: string; name: string }) {
  const list = useCompareList()
  const [full, setFull] = useState(false)
  const inList = list.includes(productId)

  function toggle() {
    const r = toggleId(readCompare(), productId)
    setFull(r.full)
    if (!r.full) saveCompare(r.list)
  }

  return (
    <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-2 text-xs">
      <label className="inline-flex cursor-pointer items-center gap-1.5 py-1 text-gray-700">
        <input
          type="checkbox"
          checked={inList}
          onChange={toggle}
          aria-label={`Compare ${name}`}
          className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
        />
        Compare
      </label>
      {inList && list.length > 1 && (
        <Link href={compareHref(list)} className="py-1 font-medium text-red-700 underline hover:text-red-800">
          View {list.length} →
        </Link>
      )}
      {full && !inList && <span role="status" className="text-amber-800">Up to {COMPARE_MAX}</span>}
    </div>
  )
}

/** Product page: add this product to (or take it off) the comparison. */
export default function CompareButton({ productId }: { productId: string }) {
  const list = useCompareList()
  const [full, setFull] = useState(false)
  const inList = list.includes(productId)

  function toggle() {
    const r = toggleId(readCompare(), productId)
    setFull(r.full)
    if (!r.full) saveCompare(r.list)
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <button
        type="button"
        onClick={toggle}
        aria-pressed={inList}
        className={
          'inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium ' +
          (inList ? 'border-red-300 bg-red-50 text-red-800 hover:bg-red-100' : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50')
        }
      >
        <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 4v16M15 4v16M4 9h5m6 0h5M4 15h5m6 0h5" />
        </svg>
        {inList ? 'In comparison' : 'Compare'}
      </button>
      {list.length > 0 && (
        <Link href={compareHref(list)} className="-my-2 py-2 text-sm font-medium text-red-700 underline hover:text-red-800">
          Compare {list.length} product{list.length === 1 ? '' : 's'} →
        </Link>
      )}
      <p role="status" aria-live="polite" className="w-full text-xs text-amber-800">
        {full && !inList ? `You can compare up to ${COMPARE_MAX} products. Remove one on the compare page first.` : ''}
      </p>
    </div>
  )
}
