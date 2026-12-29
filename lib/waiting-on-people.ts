import type { getAdminClient } from '@/lib/supabase'
import { calendarDaysBetween, pacificDate } from '@/lib/order-age'

type Db = ReturnType<typeof getAdminClient>

// "Waiting on others" on /admin (2026-12-23): steps the new tools need from
// the warehouse, purchasing and whoever answers quotes, with how long each
// has sat. Not the developer's setup steps (lib/setup-steps.ts); each line
// clears itself once done. No emails: it's only on the dashboard (the owner
// turned the email digest down).
//
// buildWaiting is pure (tests/waiting-on-people.test.ts); loadWaitingInputs
// reads the tables.

/** When stock counting went live (docs/STOCK-COUNT-PLAN.md): "no count yet" is aged from here. */
export const COUNTING_LIVE_SINCE = '2026-12-17'
/** Quote requests older than this many days get their own line. */
export const OLD_REQUEST_DAYS = 30
/** A draft purchase order not sent after this many days gets a line. */
export const STALE_DRAFT_DAYS = 3

export interface WaitingInputs {
  /** Latest applied stock count, null when none ever. */
  lastCountAppliedAt: string | null
  /** Quote requests waiting (new, not dismissed) over OLD_REQUEST_DAYS, and the oldest one's date. */
  oldRequests: { count: number; oldestAt: string | null }
  /** Draft purchase orders older than STALE_DRAFT_DAYS. */
  staleDrafts: { ref: string; id: string; createdAt: string }[]
  /** Sent / partly received purchase orders past their expected date. */
  lateOrders: { ref: string; id: string; expectedAt: string }[]
}

export interface WaitingItem {
  id: string
  title: string
  /** "7 days", "today". */
  age: string
  who: string
  href: string
}

const days = (fromIso: string, now: Date) => Math.max(0, calendarDaysBetween(pacificDate(fromIso), pacificDate(now.toISOString())))
const ageText = (n: number) => (n === 0 ? 'today' : `${n} day${n === 1 ? '' : 's'}`)

export function buildWaiting(i: WaitingInputs, now: Date = new Date()): WaitingItem[] {
  const out: WaitingItem[] = []
  if (!i.lastCountAppliedAt) {
    out.push({
      id: 'first-count', who: 'Warehouse', href: '/admin/count/plan',
      title: 'No stock count applied yet: start Shelf check 1 on the count plan (the reorder report and purchase orders need real stock)',
      age: ageText(days(`${COUNTING_LIVE_SINCE}T12:00:00Z`, now)),
    })
  }
  if (i.oldRequests.count > 0 && i.oldRequests.oldestAt) {
    out.push({
      id: 'old-requests', who: 'Quotes', href: '/admin/orders?view=followup',
      title: `${i.oldRequests.count} quote request${i.oldRequests.count === 1 ? '' : 's'} waiting over ${OLD_REQUEST_DAYS} days: answer or close them (no email) on Needs follow-up`,
      age: `oldest ${ageText(days(i.oldRequests.oldestAt, now))}`,
    })
  }
  for (const d of i.staleDrafts) {
    out.push({ id: `draft-${d.id}`, who: 'Purchasing', href: `/admin/purchase-orders/${d.id}`, title: `Purchase order ${d.ref} is still a draft: send it or delete it`, age: ageText(days(d.createdAt, now)) })
  }
  for (const o of i.lateOrders) {
    out.push({ id: `late-${o.id}`, who: 'Purchasing', href: `/admin/purchase-orders/${o.id}`, title: `Purchase order ${o.ref} is past its expected date: chase the supplier or close what won't come`, age: `${ageText(days(`${o.expectedAt}T12:00:00Z`, now))} late` })
  }
  return out
}

/** Reads the live state. A part that can't be read is left out (no line), never a crash. */
export async function loadWaitingInputs(db: Db, now: Date = new Date()): Promise<WaitingInputs> {
  const cutoff = new Date(now.getTime() - OLD_REQUEST_DAYS * 864e5).toISOString()
  const draftCutoff = new Date(now.getTime() - STALE_DRAFT_DAYS * 864e5).toISOString()
  const today = pacificDate(now.toISOString())
  const [count, oldReq, oldest, drafts, late] = await Promise.all([
    db.from('stock_counts').select('applied_at').not('applied_at', 'is', null).order('applied_at', { ascending: false }).limit(1).maybeSingle(),
    // Not a HEAD count: it hides errors (CLAUDE.md).
    db.from('order_requests').select('id', { count: 'exact' }).eq('status', 'new').is('dismissed_at', null).lt('created_at', cutoff).limit(1),
    db.from('order_requests').select('created_at').eq('status', 'new').is('dismissed_at', null).order('created_at').limit(1).maybeSingle(),
    db.from('purchase_orders').select('id, ref, created_at').eq('status', 'draft').lt('created_at', draftCutoff).order('created_at').limit(10),
    db.from('purchase_orders').select('id, ref, expected_at').in('status', ['sent', 'partly_received']).not('expected_at', 'is', null).lt('expected_at', today).order('expected_at').limit(10),
  ])
  return {
    // A failed read must not claim "no count yet": treat it as counted (no line).
    lastCountAppliedAt: count.error ? 'unknown' : ((count.data as { applied_at: string } | null)?.applied_at ?? null),
    oldRequests: oldReq.error ? { count: 0, oldestAt: null } : { count: oldReq.count ?? 0, oldestAt: (oldest.data as { created_at: string } | null)?.created_at ?? null },
    staleDrafts: drafts.error ? [] : ((drafts.data ?? []) as { id: string; ref: string; created_at: string }[]).map((d) => ({ id: d.id, ref: d.ref, createdAt: d.created_at })),
    lateOrders: late.error ? [] : ((late.data ?? []) as { id: string; ref: string; expected_at: string }[]).map((o) => ({ id: o.id, ref: o.ref, expectedAt: o.expected_at })),
  }
}
