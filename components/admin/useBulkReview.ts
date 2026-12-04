'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'

// Shared by the review pages (Description, Case-count, Name review): selection,
// rows being edited, and a bulk run that goes ROW BY ROW through the page's
// existing POST route, so every row keeps that route's guards (audit rows,
// guarded writes, rename checks). Nothing here decides what a row may do;
// each page picks the rows and the body.

/** POST to a review route; null when OK, else a message worth showing. */
export async function postReview(url: string, body: Record<string, unknown>): Promise<string | null> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return readApiError(res, 'Could not save.')
}

/** "Renamed: 9 of 10 done. Not done: SKU1: reason" (first five failures). Pure. */
export function bulkSummary(what: string, total: number, failed: string[]): string {
  return `${what}: ${total - failed.length} of ${total} done.${failed.length ? ` Not done: ${failed.slice(0, 5).join('; ')}${failed.length > 5 ? `; and ${failed.length - 5} more` : ''}` : ''}`
}

export interface BulkProgress {
  done: number
  total: number
  what: string
}

export function useBulkReview<T extends { id: string; sku: string }>(url: string) {
  const router = useRouter()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [edited, setEdited] = useState<Set<string>>(new Set())
  const [bulk, setBulk] = useState<BulkProgress | null>(null)
  const [bulkMsg, setBulkMsg] = useState<string | null>(null)

  const toggle = (id: string) => setSelected((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const onEdited = (id: string, isEdited: boolean) =>
    setEdited((cur) => { if (cur.has(id) === isEdited) return cur; const n = new Set(cur); if (isEdited) n.add(id); else n.delete(id); return n })

  /** Runs `body(row)` for each row in turn; lists failures; clears the selection; refreshes the page. */
  async function run(what: string, list: T[], body: (r: T) => Record<string, unknown>) {
    setBulkMsg(null)
    const failed: string[] = []
    for (let i = 0; i < list.length; i++) {
      setBulk({ done: i, total: list.length, what })
      try {
        const err = await postReview(url, { id: list[i].id, ...body(list[i]) })
        if (err) failed.push(`${list[i].sku}: ${err}`)
      } catch {
        failed.push(`${list[i].sku}: network error`)
      }
    }
    setBulk(null)
    setSelected(new Set())
    setBulkMsg(bulkSummary(what, list.length, failed))
    router.refresh()
  }

  return { selected, setSelected, toggle, edited, onEdited, bulk, bulkMsg, run }
}
