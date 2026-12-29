import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { DAILY, SIGN_IN, TASKS } from '@/lib/rep-guide'

// The quick start is what reps learn the site from, so a link to a page that
// was renamed or removed is a broken instruction, not just a 404. Catalog
// pages live under app/(catalog).

const ROOT = path.resolve(__dirname, '..')
function pageExists(href: string): boolean {
  const parts = href.split(/[?#]/)[0].split('/').filter(Boolean)
  return [path.join(ROOT, 'app', ...parts, 'page.tsx'), path.join(ROOT, 'app', '(catalog)', ...parts, 'page.tsx')].some((p) => fs.existsSync(p))
}
const steps = [...SIGN_IN, ...DAILY, ...TASKS.flatMap((t) => t.steps)]

describe('rep quick start', () => {
  it('links only to pages that exist', () => {
    const links = steps.map((s) => s.href).filter((h): h is string => Boolean(h))
    expect(links.length).toBeGreaterThan(5)
    expect(links.filter((h) => !pageExists(h))).toEqual([])
  })
  it('every linked step names its link in its text (so the page can link it)', () => {
    expect(steps.filter((s) => Boolean(s.href) !== Boolean(s.link) || (s.link && !s.text.includes(s.link)))).toEqual([])
  })
  it('the button names it tells reps to look for exist in the code', () => {
    const src = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
    const labels: [string, string][] = [
      ['components/rep/StartOrderForCustomer.tsx', 'Start an order for'],
      ['components/LogCall.tsx', 'Log a call'],
      ['components/catalog/QuoteShare.tsx', 'Share quote with customer'],
      ['components/catalog/SavedOrderControls.tsx', 'Save order…'],
      ['app/(catalog)/cart/page.tsx', 'Placed by (rep)'],
      ['app/(catalog)/cart/page.tsx', 'Submit Order Request'],
      ['components/rep/SuggestCustomerInfo.tsx', 'Send to the office'],
      ['components/line-card/LineCard.tsx', 'Build line card'],
      ['components/catalog/TierSwitcher.tsx', 'Rep pricing'],
    ]
    expect(labels.filter(([f, l]) => !src(f).includes(l))).toEqual([])
  })
  it('unique section ids', () => {
    expect(new Set(TASKS.map((t) => t.id)).size).toBe(TASKS.length)
  })
})
