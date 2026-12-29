'use client'

import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { getBrowserSession } from '@/lib/auth-session'
import { isStaffRole } from '@/lib/stock-visibility'
import StockBadge from './StockBadge'
import { isPlaceholderQty } from '@/lib/stock-display'

// Stock for signed-in reps and admins when it's hidden from customers
// (lib/stock-visibility.ts). The cached catalog pages carry no stock; every
// badge on the page registers its product, and one request (/api/stock)
// fetches them all, only for staff. Customers never ask and see nothing.

interface Ctx { active: boolean; staff: boolean; stock: Record<string, number>; want: (id: string) => void }
const StaffStockContext = createContext<Ctx>({ active: false, staff: false, stock: {}, want: () => {} })

export function StaffStockProvider({ active, children }: { active: boolean; children: React.ReactNode }) {
  const [staff, setStaff] = useState(false)
  const [stock, setStock] = useState<Record<string, number>>({})
  const pending = useRef(new Set<string>())
  const asked = useRef(new Set<string>())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!active) return
    function check() { getBrowserSession().then((s) => setStaff(isStaffRole(s?.user.app_metadata?.role))).catch(() => setStaff(false)) }
    check()
    // bfcache restores (Back after signing out) re-check, like lib/use-is-rep.ts.
    window.addEventListener('pageshow', check)
    return () => window.removeEventListener('pageshow', check)
  }, [active])

  function flush() {
    timer.current = null
    const ids = [...pending.current].filter((id) => !asked.current.has(id))
    pending.current.clear()
    if (!ids.length) return
    for (const id of ids) asked.current.add(id)
    fetch('/api/stock', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) })
      .then((r) => (r.ok ? r.json() : { stock: {} }))
      .then((j: { stock?: Record<string, number> }) => setStock((s) => ({ ...s, ...(j.stock ?? {}) })))
      .catch(() => {})
  }

  // Effects register their product; once the session says staff, gather a
  // tick's worth and fetch them in one request.
  const want = (id: string) => {
    pending.current.add(id)
    if (staff && !timer.current) timer.current = setTimeout(flush, 30)
  }
  useEffect(() => {
    if (staff && pending.current.size && !timer.current) timer.current = setTimeout(flush, 30)
  }, [staff])

  return <StaffStockContext.Provider value={{ active, staff, stock, want }}>{children}</StaffStockContext.Provider>
}

/** This product's stock for a rep/admin while stock is hidden from customers; undefined otherwise. */
export function useStaffStock(productId: string): number | undefined {
  const { active, staff, stock, want } = useContext(StaffStockContext)
  useEffect(() => { if (active) want(productId) }, [active, productId]) // eslint-disable-line react-hooks/exhaustive-deps
  return active && staff ? stock[productId] : undefined
}

/** The stock badge (and, on the product page, the count) for reps and admins only. */
export function StaffStockBadge({ productId, detail = false }: { productId: string; detail?: boolean }) {
  const qty = useStaffStock(productId)
  if (qty === undefined) return null
  return (
    <span title="Shown to reps and admins only" className="inline-flex items-center">
      <StockBadge qty={qty} />
      {detail && qty > 0 && (
        <span className="ml-2 text-xs text-gray-500">
          {isPlaceholderQty(qty) ? `Not counted yet: Erply shows ${qty}, a placeholder (reps only)` : `${qty} units available (reps only)`}
        </span>
      )}
    </span>
  )
}
