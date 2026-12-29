// Visitor funnel math for /admin/analytics, from analytics_events rows that
// carry a visitor_id (migration 0056) and an optional source (0062). Pure.

export interface FunnelEvent {
  visitor_id: string
  type: string
  source?: string | null
}

export interface FunnelStep {
  label: string
  visitors: number
}

export interface QrSummary {
  /** Product views opened from a printed line-card QR code. */
  scans: number
  /** Distinct visitors who scanned at least one code in the period. */
  visitors: number
  /** Of those visitors, how many also did each step (any time in the period). */
  addedToCart: number
  openedCart: number
  submittedQuote: number
}

/**
 * Test visitors (the e2e suites give theirs this prefix and delete their
 * events after each run): never counted. Until 2026-12-29 the browser suite
 * used random ids, and 614 of 976 "added to cart" visitors in 60 days were it.
 */
export const TEST_VISITOR_PREFIX = 'e2etest-'

/** Who opened the cart (cart_view source, since 2026-12-29), and how far they got. */
export interface AudienceStep {
  audience: 'priced' | 'no_tier' | 'guest'
  openedCart: number
  startedForm: number
  submitted: number
}

export interface BlockedReason {
  /** analytics_events.source of a quote_submit_blocked event (lib/quote-form-events.ts). */
  reason: string
  /** Distinct visitors who hit it at least once. */
  visitors: number
}

export function summarizeFunnel(allRows: FunnelEvent[]): { steps: FunnelStep[]; qr: QrSummary; blocked: BlockedReason[]; byAudience: AudienceStep[] } {
  const rows = allRows.filter((r) => !r.visitor_id.startsWith(TEST_VISITOR_PREFIX))
  const all = new Set<string>()
  const byType = new Map<string, Set<string>>()
  const qrVisitors = new Set<string>()
  let scans = 0
  for (const r of rows) {
    all.add(r.visitor_id)
    let s = byType.get(r.type)
    if (!s) byType.set(r.type, (s = new Set()))
    s.add(r.visitor_id)
    if (r.source === 'qr' && r.type === 'view') {
      scans++
      qrVisitors.add(r.visitor_id)
    }
  }
  const count = (t: string) => byType.get(t)?.size ?? 0
  const qrDid = (t: string) => [...qrVisitors].filter((v) => byType.get(t)?.has(v)).length
  const blockedBy = new Map<string, Set<string>>()
  for (const r of rows) {
    if (r.type !== 'quote_submit_blocked') continue
    const k = r.source ?? 'missing_other'
    let s = blockedBy.get(k)
    if (!s) blockedBy.set(k, (s = new Set()))
    s.add(r.visitor_id)
  }
  // The form step is only tracked since migration 0075; before that it would
  // read 0 and look like everyone quit there, so it's left out until it exists.
  const formStep = byType.has('quote_form_started') ? [{ label: 'Started the quote form', visitors: count('quote_form_started') }] : []

  // Cart openers by audience (the cart_view source): did hidden prices lose them?
  const audienceOf = new Map<string, AudienceStep['audience']>()
  for (const r of rows) {
    if (r.type === 'cart_view' && (r.source === 'priced' || r.source === 'no_tier' || r.source === 'guest')) audienceOf.set(r.visitor_id, r.source)
  }
  const byAudience: AudienceStep[] = (['priced', 'no_tier', 'guest'] as const).map((a) => {
    const vs = [...audienceOf].filter(([, x]) => x === a).map(([v]) => v)
    return {
      audience: a,
      openedCart: vs.length,
      startedForm: vs.filter((v) => byType.get('quote_form_started')?.has(v)).length,
      submitted: vs.filter((v) => byType.get('quote_submitted')?.has(v)).length,
    }
  }).filter((x) => x.openedCart > 0)

  return {
    byAudience,
    // Step 1 is every tracked visitor, not only those who viewed or searched,
    // so someone who went straight to Quick Order still counts as a visitor.
    // Later steps are each counted on their own, not as a strict subset of
    // the step before (a reorder skips "added to cart" via the product page).
    steps: [
      { label: 'Visited (viewed, searched or used the cart)', visitors: all.size },
      { label: 'Added to cart', visitors: count('add_to_cart') },
      { label: 'Opened cart', visitors: count('cart_view') },
      ...formStep,
      { label: 'Submitted a quote', visitors: count('quote_submitted') },
    ],
    blocked: [...blockedBy]
      .map(([reason, v]) => ({ reason, visitors: v.size }))
      .sort((a, b) => b.visitors - a.visitors || a.reason.localeCompare(b.reason)),
    qr: {
      scans,
      visitors: qrVisitors.size,
      addedToCart: qrDid('add_to_cart'),
      openedCart: qrDid('cart_view'),
      submittedQuote: qrDid('quote_submitted'),
    },
  }
}
