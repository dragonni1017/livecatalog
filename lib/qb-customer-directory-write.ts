import type { QbCustomerDirectoryEntry } from '@/lib/qbxml'

// Writes one page of the QuickBooks customer pull into qb_customer_directory
// (app/api/qbwc/route.ts, customer_full_query). Every row carries the same keys
// (CLAUDE.md bulk-upsert rule), including sales_rep (migration 0101), so a
// customer whose Rep was cleared in QuickBooks is cleared here too.
//
// Before 0101 is applied the sales_rep column doesn't exist and PostgREST
// rejects the whole upsert; the page is then written again without it, so the
// pull keeps storing names, emails and phones exactly as before.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export function isMissingSalesRepColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  return (error.code === 'PGRST204' || error.code === '42703') && /sales_rep/.test(error.message ?? '')
}

export async function upsertCustomerDirectoryPage(
  db: Db,
  customers: QbCustomerDirectoryEntry[],
  pulledAt: string = new Date().toISOString(),
): Promise<{ error: { message?: string } | null; salesRepStored: boolean }> {
  if (customers.length === 0) return { error: null, salesRepStored: true }
  const base = customers.map((c) => ({
    qb_customer_list_id: c.listId,
    full_name: c.fullName,
    company_name: c.companyName ?? null,
    email: c.email ?? null,
    phone: c.phone ?? null,
    pulled_at: pulledAt,
  }))
  const { error } = await db.from('qb_customer_directory').upsert(base.map((r, i) => ({ ...r, sales_rep: customers[i].salesRep ?? null })))
  if (!error) return { error: null, salesRepStored: true }
  if (!isMissingSalesRepColumn(error)) return { error, salesRepStored: false }
  const retry = await db.from('qb_customer_directory').upsert(base)
  return { error: retry.error ?? null, salesRepStored: false }
}
