import type { DisplaySettings } from './display-settings'

// "Hide stock from customers" (owner, 2026-12-17): when BOTH "Stock badge /
// quantity" boxes on /admin/display-settings are off, customers and guests see
// no stock anywhere (no badge or count, no "In stock only" filter, no sold-out
// form or alternatives, no backorder messages, no stock in quick order / CSV /
// buy again / order guides), and the stock number is not sent to their
// browser. Sold-out products stay visible and orderable. Signed-in reps and
// admins still see stock, loaded separately (/api/stock), because the product
// pages are cached and the same for everyone. Pure.

export function stockHiddenFromCustomers(s: Pick<DisplaySettings, 'show_stock_listing' | 'show_stock_detail'>): boolean {
  return !s.show_stock_listing && !s.show_stock_detail
}

/** Reps and admins always see stock. */
export function isStaffRole(role: unknown): boolean {
  return role === 'rep' || role === 'admin'
}
