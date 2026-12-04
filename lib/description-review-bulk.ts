// Which description-review rows "Approve all" may approve: pending, no photo
// note (a note means the photo disagreed with the record and needs a person),
// not being edited on screen, and still attached to a product.
export interface BulkCandidate {
  id: string
  status: string
  problem: string
  product: unknown | null
}

export function bulkApprovable<T extends BulkCandidate>(rows: T[], editing: Set<string>): T[] {
  return rows.filter((r) => r.status === 'pending' && !r.problem?.trim() && !editing.has(r.id) && r.product != null)
}
