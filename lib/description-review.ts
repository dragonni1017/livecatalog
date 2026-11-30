// Description review decisions (migration 0082, /admin/description-review). Pure.
//
// Approving a row writes the description to the catalog only while the
// product still has no real description (meaningfulDescription in
// lib/product-description.ts), the same guard as the description scripts.

export type DescriptionReviewAction = 'approve' | 'skip' | 'reopen'

export interface DescriptionReviewRequest {
  id: string
  action: DescriptionReviewAction
  /** Approve only: the description to write (the proposal, or an edit of it). */
  description?: string
}

export const MAX_DESCRIPTION_LENGTH = 1000

export function parseDescriptionReviewBody(body: unknown): DescriptionReviewRequest | { error: string } {
  if (!body || typeof body !== 'object') return { error: 'Invalid request' }
  const b = body as Record<string, unknown>
  const id = typeof b.id === 'string' ? b.id.trim() : ''
  if (!id) return { error: 'Missing id' }
  if (b.action !== 'approve' && b.action !== 'skip' && b.action !== 'reopen') {
    return { error: 'Action must be approve, skip or reopen' }
  }
  if (b.action !== 'approve') return { id, action: b.action }
  const description = typeof b.description === 'string' ? b.description.replace(/\s+/g, ' ').trim() : ''
  if (!description) return { error: 'Enter the description.' }
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    return { error: `Keep the description under ${MAX_DESCRIPTION_LENGTH} characters.` }
  }
  return { id, action: 'approve', description }
}
