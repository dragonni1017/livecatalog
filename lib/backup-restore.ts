// Planning for scripts/restore-from-backup.mjs (pure; no app imports so the
// script can load it with plain `node`). Compares a table's backup rows with
// its live rows by primary key:
//   insert  - in the backup, gone live (deleted since): put back
//   update  - in both, some backed-up column differs: set back to the backup
//   same    - nothing to do
//   liveOnly- live rows the backup doesn't have (created since): LEFT ALONE,
//             a restore never deletes.
// Only columns present in the backup are compared and written, so a column
// added after the backup keeps its live value.

export type Row = Record<string, unknown>

export interface RestorePlan {
  insert: Row[]
  update: { row: Row; changed: string[] }[]
  same: number
  liveOnly: number
}

export const keyOf = (row: Row, key: string[]): string => key.map((k) => String(row[k] ?? '')).join('\u0000')

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

export function planRestore(backupRows: Row[], liveRows: Row[], key: string[], only?: Set<string>): RestorePlan {
  if (!key.length) throw new Error('a primary key is required')
  const live = new Map(liveRows.map((r) => [keyOf(r, key), r]))
  const plan: RestorePlan = { insert: [], update: [], same: 0, liveOnly: 0 }
  const seen = new Set<string>()
  for (const b of backupRows) {
    const k = keyOf(b, key)
    if (only && !only.has(key.length === 1 ? String(b[key[0]]) : k)) continue
    seen.add(k)
    const l = live.get(k)
    if (!l) { plan.insert.push(b); continue }
    const changed = Object.keys(b).filter((c) => !sameValue(b[c], l[c]))
    if (changed.length) plan.update.push({ row: b, changed })
    else plan.same++
  }
  if (!only) for (const k of live.keys()) if (!seen.has(k)) plan.liveOnly++
  return plan
}
