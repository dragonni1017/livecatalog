// Stock count planner (docs/COUNT-PLANNER-PLAN.md phase 1): what to count
// next so each hour of counting unlocks the most reorder suggestions. Pure;
// the loader is lib/count-plan-load.ts.
//
// Owner's decisions (2026-12-22):
//   - rank by sales value: pieces per day (the reorder report's rate) x the
//     wholesale price per piece (products.case_price_cents); no price -> the
//     category's median
//   - sessions of SESSION_SIZE products, best value first; big categories
//     split ("Plush · best sellers 1", "... 2")
//   - products at 0 that sell get a quick shelf check (count 0 = empty),
//     ranked with the other sessions by value
//   - counting pace unknown: measured from counted_at once counts exist

export const SESSION_SIZE = 50
/** A product counted longer ago than this is due again (same as the progress page). */
export const STALE_DAYS = 90
/** Gaps between two counted products longer than this are breaks, not pace. */
export const PACE_MAX_GAP_SECONDS = 600
/** Gaps needed before a pace is shown. */
export const PACE_MIN_GAPS = 10

export interface PlanProduct {
  id: string
  sku: string
  name: string
  category: string
  /** Erply stock (copied nightly); 1000 / 999 / 0 / blank are placeholders until counted. */
  stock: number | null
  /** Pieces per day (lib/reorder.ts salesRate). */
  ratePerDay: number
  /** Wholesale price per piece in cents, null when unknown. */
  unitCents: number | null
  /** Latest applied count, null when never counted. */
  lastCounted: string | null
  /** Still on placeholder stock and never counted (reorder status count_first). */
  countFirst: boolean
}

export type SessionKind = 'shelf' | 'category'

export interface PlanSession {
  kind: SessionKind
  label: string
  category: string | null
  part: number
  parts: number
  productIds: string[]
  /** Cents per day these products sell. */
  valuePerDay: number
  /** Share of all sales value (0-1) on known stock once this and every session before it is done. */
  coverageAfter: number
}

export interface CountPlan {
  sessions: PlanSession[]
  /**
   * Cents per day: all selling products; the part on counted (not stale)
   * stock; the part on known stock: counted, or never counted but on real
   * stock (not a placeholder), which the reorder report trusts too.
   */
  totalValue: number
  countedValue: number
  knownValue: number
  /** knownValue / totalValue (0-1). */
  coverage: number
  /** Products in the plan (not counted, or stale), and how many are shelf checks. */
  toCount: number
  shelfChecks: number
  /** Products left out because they're on an open count. */
  onOpenCount: number
}

const DAY_MS = 864e5

function median(xs: number[]): number | null {
  if (xs.length === 0) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** Cents per day per product; a product without a price gets its category's median (else the overall median). */
export function valuesPerDay(products: PlanProduct[]): Map<string, number> {
  const byCat = new Map<string, number[]>()
  for (const p of products) if (p.unitCents && p.unitCents > 0) byCat.set(p.category, [...(byCat.get(p.category) ?? []), p.unitCents])
  const overall = median(products.map((p) => p.unitCents ?? 0).filter((c) => c > 0)) ?? 0
  const catMedian = new Map([...byCat].map(([c, xs]) => [c, median(xs) ?? overall]))
  return new Map(products.map((p) => {
    const unit = p.unitCents && p.unitCents > 0 ? p.unitCents : catMedian.get(p.category) ?? overall
    return [p.id, Math.max(0, p.ratePerDay) * unit]
  }))
}

const isStale = (iso: string, now: Date) => now.getTime() - Date.parse(iso) > STALE_DAYS * DAY_MS

/** A shelf check: never counted, shows 0 (or blank), sells. */
export const isShelfCheck = (p: PlanProduct) => p.countFirst && (p.stock ?? 0) <= 0

/**
 * The plan. `onOpenCount` = products already on an open or submitted count
 * (left out: they're being counted). Shelf-check and category sessions are
 * ranked together by value; a group's parts stay in order.
 */
export function buildPlan(products: PlanProduct[], onOpenCount: ReadonlySet<string> = new Set(), now: Date = new Date(), size: number = SESSION_SIZE): CountPlan {
  const value = valuesPerDay(products)
  const v = (p: PlanProduct) => value.get(p.id) ?? 0
  const selling = products.filter((p) => p.ratePerDay > 0)
  const totalValue = selling.reduce((s, p) => s + v(p), 0)
  // Due: never counted on placeholder stock, or counted too long ago.
  const due = (p: PlanProduct) => p.countFirst || (p.lastCounted != null && isStale(p.lastCounted, now))
  const countedValue = selling.filter((p) => p.lastCounted && !isStale(p.lastCounted, now)).reduce((s, p) => s + v(p), 0)
  const todo = selling.filter((p) => due(p))
  const knownValue = totalValue - todo.reduce((s, p) => s + v(p), 0)
  const free = todo.filter((p) => !onOpenCount.has(p.id))
  const byValue = (a: PlanProduct, b: PlanProduct) => v(b) - v(a) || a.sku.localeCompare(b.sku)

  const chunk = (list: PlanProduct[]) => {
    const out: PlanProduct[][] = []
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
    return out
  }
  const make = (kind: SessionKind, category: string | null, parts: PlanProduct[][]): Omit<PlanSession, 'coverageAfter'>[] =>
    parts.map((ps, i) => ({
      kind,
      label: kind === 'shelf' ? `Shelf check ${i + 1}` : `${category} · best sellers${parts.length > 1 ? ` ${i + 1}` : ''}`,
      category,
      part: i + 1,
      parts: parts.length,
      productIds: ps.map((p) => p.id),
      valuePerDay: ps.reduce((s, p) => s + v(p), 0),
    }))

  const shelf = free.filter(isShelfCheck).sort(byValue)
  const rest = free.filter((p) => !isShelfCheck(p))
  const cats = new Map<string, PlanProduct[]>()
  for (const p of rest) cats.set(p.category, [...(cats.get(p.category) ?? []), p])
  const all = [...make('shelf', null, chunk(shelf)), ...[...cats].flatMap(([c, ps]) => make('category', c, chunk(ps.sort(byValue))))]
  // Best value first; a group's parts stay in order (part 2 never before part 1).
  all.sort((a, b) => b.valuePerDay - a.valuePerDay || a.label.localeCompare(b.label))
  const group = (x: { kind: SessionKind; category: string | null }) => (x.kind === 'shelf' ? 'shelf' : 'cat:' + x.category)
  const seen = new Map<string, number>()
  const ordered: typeof all = []
  const pending = [...all]
  while (pending.length) {
    const i = pending.findIndex((x) => x.part === (seen.get(group(x)) ?? 0) + 1)
    const [x] = pending.splice(i === -1 ? 0 : i, 1)
    seen.set(group(x), x.part)
    ordered.push(x)
  }

  let covered = knownValue
  const sessions = ordered.map((s) => {
    covered += s.valuePerDay
    return { ...s, coverageAfter: totalValue > 0 ? Math.min(1, covered / totalValue) : 0 }
  })
  return {
    sessions,
    totalValue,
    countedValue,
    knownValue,
    coverage: totalValue > 0 ? knownValue / totalValue : 0,
    toCount: free.length,
    shelfChecks: shelf.length,
    onOpenCount: todo.length - free.length,
  }
}

/**
 * Seconds per product from real counts: per count, the gaps between
 * consecutive counted_at (breaks over PACE_MAX_GAP_SECONDS ignored), median.
 * Null until there are PACE_MIN_GAPS gaps.
 */
export function paceSeconds(countedAtByCount: string[][]): number | null {
  const gaps: number[] = []
  for (const times of countedAtByCount) {
    const t = times.map((x) => Date.parse(x)).filter(Number.isFinite).sort((a, b) => a - b)
    for (let i = 1; i < t.length; i++) {
      const g = (t[i] - t[i - 1]) / 1000
      if (g > 0 && g <= PACE_MAX_GAP_SECONDS) gaps.push(g)
    }
  }
  return gaps.length >= PACE_MIN_GAPS ? median(gaps) : null
}

/** "4.1%", "<0.1%": a session's share of all sales value. */
export function sharePct(value: number, total: number): string {
  if (total <= 0 || value <= 0) return '0%'
  const pct = (value / total) * 100
  return pct < 0.1 ? '<0.1%' : `${pct >= 10 ? Math.round(pct) : Math.round(pct * 10) / 10}%`
}

/** A session as a "Count next" button (components/admin/StockCountStart.tsx). */
export function sessionSuggestion(s: PlanSession, totalValue: number) {
  const n = s.productIds.length
  return {
    kind: 'session' as const,
    id: s.label,
    label: s.label,
    uncounted: n,
    productIds: s.productIds,
    detail: `${n} product${n === 1 ? '' : 's'} · adds ${sharePct(s.valuePerDay, totalValue)} of sales`,
  }
}

/** Minutes for a session at the measured pace, rounded up; null until a pace is known. */
export function sessionMinutes(products: number, paceSeconds: number | null): number | null {
  if (paceSeconds == null || paceSeconds <= 0) return null
  return Math.max(1, Math.ceil((products * paceSeconds) / 60))
}

/**
 * Hours of counting (at the measured pace) until known stock reaches `goal`:
 * 0 when it already has; null without a pace or if the plan never gets there.
 */
export function hoursToCoverage(sessions: PlanSession[], paceSeconds: number | null, goal: number, coverageNow: number): number | null {
  if (paceSeconds == null || paceSeconds <= 0) return null
  if (coverageNow >= goal) return 0
  const i = sessions.findIndex((s) => s.coverageAfter >= goal)
  if (i === -1) return null
  const products = sessions.slice(0, i + 1).reduce((n, s) => n + s.productIds.length, 0)
  return Math.round(((products * paceSeconds) / 3600) * 10) / 10
}
