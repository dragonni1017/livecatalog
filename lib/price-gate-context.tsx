'use client'

import { createContext, useContext } from 'react'

// Whether "Show prices only to approved customers" (migration 0093) is on,
// for client components that have no server parent of their own (cart,
// favorites, quick order, search). Set once by the catalog layout from
// display_settings; a plain setting, not who the visitor is, so the layout
// stays cacheable. Who may actually see prices: lib/use-gated-prices.ts.
const PriceGateContext = createContext(false)

export function PriceGateProvider({ gated, children }: { gated: boolean; children: React.ReactNode }) {
  return <PriceGateContext.Provider value={gated}>{children}</PriceGateContext.Provider>
}

export function usePricesGated(): boolean {
  return useContext(PriceGateContext)
}
