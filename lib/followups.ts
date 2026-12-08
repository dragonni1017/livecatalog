// Follow-up calls to QuickBooks customers (migration 0107). "Log a call" on
// /admin/gone-quiet and a rep's customer page; the latest call per customer
// shows next to it, and the gone-quiet list can leave out anyone called
// recently.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export const OUTCOMES = ['reached', 'will_order', 'left_message', 'no_answer', 'not_interested', 'other'] as const
export type Outcome = (typeof OUTCOMES)[number]
export const OUTCOME_LABEL: Record<Outcome, string> = {
  reached: 'Talked to them',
  will_order: 'Will order',
  left_message: 'Left a message',
  no_answer: 'No answer',
  not_interested: 'Not interested',
  other: 'Other',
}
export const NOTE_MAX = 1000
/** "Called recently" for the gone-quiet filter. */
export const RECENT_DAYS = 14

export interface Followup {
  id: string
  qb_customer_list_id: string
  outcome: Outcome
  note: string | null
  logged_by: string
  logged_at: string
}

export function validateFollowup(input: unknown): { ok: true; listId: string; outcome: Outcome; note: string | null } | { ok: false; error: string } {
  const b = (input ?? {}) as Record<string, unknown>
  const listId = typeof b.listId === 'string' && b.listId.length > 0 && b.listId.length <= 64 ? b.listId : ''
  if (!listId) return { ok: false, error: 'Missing customer.' }
  const outcome = (OUTCOMES as readonly string[]).includes(String(b.outcome)) ? (b.outcome as Outcome) : null
  if (!outcome) return { ok: false, error: 'Choose how the call went.' }
  const note = typeof b.note === 'string' ? b.note.trim() : ''
  if (note.length > NOTE_MAX) return { ok: false, error: `Keep the note under ${NOTE_MAX} characters.` }
  if (outcome === 'other' && !note) return { ok: false, error: 'Add a note for "Other".' }
  return { ok: true, listId, outcome, note: note || null }
}

export const isMissingTable = (e: { code?: string } | null | undefined) => !!e && (e.code === 'PGRST205' || e.code === '42P01')

/** Latest call per customer. available=false (and an empty map) before migration 0107 or on error; never throws. */
export async function loadLatestFollowups(db: Db, listIds: string[]): Promise<{ available: boolean; byId: Map<string, Followup> }> {
  const byId = new Map<string, Followup>()
  const ids = [...new Set(listIds)]
  for (let i = 0; i < ids.length; i += 200) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db
        .from('customer_followups')
        .select('id, qb_customer_list_id, outcome, note, logged_by, logged_at')
        .in('qb_customer_list_id', ids.slice(i, i + 200))
        .order('logged_at', { ascending: false })
        .range(from, from + 999)
      if (error) return { available: false, byId: new Map() }
      for (const f of (data ?? []) as Followup[]) if (!byId.has(f.qb_customer_list_id)) byId.set(f.qb_customer_list_id, f)
      if ((data ?? []).length < 1000) break
    }
  }
  return { available: true, byId }
}

/** One customer's calls, newest first. null before migration 0107. */
export async function loadFollowupHistory(db: Db, listId: string, limit = 20): Promise<Followup[] | null> {
  const { data, error } = await db
    .from('customer_followups')
    .select('id, qb_customer_list_id, outcome, note, logged_by, logged_at')
    .eq('qb_customer_list_id', listId)
    .order('logged_at', { ascending: false })
    .limit(limit)
  if (error) return null
  return (data ?? []) as Followup[]
}

export function calledWithin(f: Followup | undefined, days: number, now = new Date()): boolean {
  return !!f && now.getTime() - Date.parse(f.logged_at) < days * 864e5
}

/** "today", "yesterday", "5 days ago". */
export function ago(iso: string, now = new Date()): string {
  const d = Math.floor((now.getTime() - Date.parse(iso)) / 864e5)
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`
}

/** Store one call. Throws on a database error; null before migration 0107. */
export async function insertFollowup(db: Db, row: { listId: string; outcome: Outcome; note: string | null; by: string }): Promise<Followup | null> {
  const { data, error } = await db
    .from('customer_followups')
    .insert({ qb_customer_list_id: row.listId, outcome: row.outcome, note: row.note, logged_by: row.by })
    .select('id, qb_customer_list_id, outcome, note, logged_by, logged_at')
    .single()
  if (isMissingTable(error)) return null
  if (error) throw new Error(error.message)
  return data as Followup
}
