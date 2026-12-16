'use client'

import { useState } from 'react'

// Long admin review queues (descriptions, case counts, names: hundreds of
// rows, each with a photo and buttons, up to 83,000 px tall) draw 50 rows
// at a time. Bulk tools act on the rows drawn, so nothing is bulk-approved
// unseen. A new tab or filter (resetKey) starts again from the first 50.

export const SHOW_STEP = 50

/** The first `limit` rows, how many are left, and a way to draw more. */
export function useShowMore<T>(rows: T[], resetKey: string, step = SHOW_STEP) {
  const [state, setState] = useState({ key: resetKey, limit: step })
  const limit = state.key === resetKey ? state.limit : step
  return {
    visible: rows.slice(0, limit),
    left: Math.max(0, rows.length - limit),
    more: () => setState({ key: resetKey, limit: limit + step }),
  }
}

export function ShowMoreButton({ left, onMore, step = SHOW_STEP }: { left: number; onMore: () => void; step?: number }) {
  if (left <= 0) return null
  return (
    <div className="mt-4 flex justify-center">
      <button type="button" onClick={onMore} className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">
        Show {Math.min(step, left)} more ({left} left)
      </button>
    </div>
  )
}
