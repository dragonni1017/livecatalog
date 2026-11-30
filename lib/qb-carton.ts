/**
 * Carton figures read from a QuickBooks item description, e.g.
 * "Spinner Ball - 216/cs 23X11X16 - 34 LBS" -> 23 x 11 x 16 in, 34 lb.
 *
 * Moved unchanged out of scripts/create-products-from-qb.ts so the product
 * creation planner and the New products admin page read QuickBooks the same
 * way. Imports carry a literal ".ts" because scripts load this under Node's
 * native type stripping (see tsconfig's allowImportingTsExtensions).
 *
 * The case_* columns are inches and pounds (migration 0045), so metric
 * figures are reported, never converted, and unitless dims are only trusted
 * next to a weight in lbs (the house pattern, P257281 confirmed inches).
 */
import { implausibleCaseMeasurement } from './measurements.ts'

const NUM = String.raw`(\d+(?:\.\d+)?)`
const DIM_UNIT = String.raw`\s*("|''|in(?:ch(?:es)?)?\b|cm\b|mm\b)?`
const DIMS_RE = new RegExp(`${NUM}${DIM_UNIT}\\s*[x×]\\s*${NUM}${DIM_UNIT}\\s*[x×]\\s*${NUM}${DIM_UNIT}`, 'i')
const WEIGHT_RE = new RegExp(`${NUM}\\s*(lbs?|pounds?|kgs?)\\b`, 'i')

export interface Measured {
  case_length_in: number | null; case_width_in: number | null; case_height_in: number | null; case_weight_lb: number | null
  basis: string; flag: string
}

export function parseMeasurements(text: string): { m: Measured; rest: string } {
  const empty: Measured = { case_length_in: null, case_width_in: null, case_height_in: null, case_weight_lb: null, basis: '', flag: '' }
  let rest = text
  const d = DIMS_RE.exec(rest)
  if (d) rest = rest.replace(d[0], ' ')
  const w = WEIGHT_RE.exec(rest)
  if (w) rest = rest.replace(w[0], ' ')
  if (!d && !w) return { m: { ...empty, flag: 'no carton figures in QB desc' }, rest }

  const units = d ? [d[2], d[4], d[6]].map((u) => (u ? (/cm|mm/i.test(u) ? 'metric' : 'in') : null)) : []
  const weightUnit = w ? (/kg/i.test(w[2]) ? 'kg' : 'lb') : null

  if (d && units.includes('metric')) return { m: { ...empty, flag: `metric dims "${d[0].trim()}" -- not converted (0045 is inches)` }, rest }
  if (weightUnit === 'kg') return { m: { ...empty, flag: `weight in kg "${w![0]}" -- not converted (0045 is pounds)` }, rest }

  const explicitIn = units.some((u) => u === 'in')
  const allUnitless = units.length > 0 && units.every((u) => u === null)
  let basis = ''
  if (d && explicitIn) basis = 'explicit inches'
  else if (d && allUnitless && weightUnit === 'lb') basis = 'unitless dims + lbs (house pattern, P257281 confirmed inches)'
  else if (d && allUnitless) return { m: { ...empty, flag: `unitless dims "${d[0].trim()}" with no lbs weight -- unit ambiguous` }, rest }

  const m: Measured = {
    case_length_in: d ? Number(d[1]) : null,
    case_width_in: d ? Number(d[3]) : null,
    case_height_in: d ? Number(d[5]) : null,
    case_weight_lb: w ? Number(w[1]) : null,
    basis: basis || (w ? 'weight only (lbs)' : ''),
    flag: '',
  }
  if (!d) m.flag = 'weight only, no dims'
  else if (!w) m.flag = 'dims only, no weight'
  const bad = implausibleCaseMeasurement(m)
  if (bad) return { m: { ...empty, flag: `implausible: ${bad}` }, rest }
  return { m, rest }
}
