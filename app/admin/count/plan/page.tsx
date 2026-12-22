import Link from 'next/link'
import type { Metadata } from 'next'
import { getAdminClient } from '@/lib/supabase'
import { loadCountPlan, type LoadedPlan } from '@/lib/count-plan-load'
import { SESSION_SIZE, sharePct, STALE_DAYS } from '@/lib/count-plan'
import StartSessionButton from '@/components/admin/StartSessionButton'

export const metadata: Metadata = { title: 'Count plan' }

export const dynamic = 'force-dynamic'

const SHOWN = 40
const n = (x: number) => x.toLocaleString('en-US')
const pct = (x: number) => `${Math.round(x * 100)}%`

// Stock count planner (docs/COUNT-PLANNER-PLAN.md): what to count next so
// each session puts the most sales on known stock. Start opens a normal
// count; nothing reaches Erply until it's applied.
export default async function CountPlanPage() {
  let plan: LoadedPlan | null = null
  try {
    plan = await loadCountPlan(getAdminClient())
  } catch (err) {
    console.error('[admin/count/plan]', err instanceof Error ? err.message : err)
  }
  const th = 'px-3 py-2 text-left text-xs font-semibold text-gray-600'
  const td = 'px-3 py-2 text-sm text-gray-800'
  const next5 = plan?.sessions.slice(0, 5) ?? []
  const after5 = next5.length ? next5[next5.length - 1].coverageAfter : plan?.coverage ?? 0
  const reach = (goal: number) => (plan ? plan.sessions.findIndex((s) => s.coverageAfter >= goal) + 1 : 0)
  const rest = plan?.sessions.slice(SHOWN) ?? []

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-5xl px-4 py-8">
        <Link href="/admin/count" className="text-sm text-red-600 hover:text-red-700">← Stock count</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Count plan</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">
          What to count next so each session puts the most sales on known stock. Sessions of up to {SESSION_SIZE} products, best sellers
          first. <strong>Shelf checks</strong> are products that sell but show 0: count 0 if the shelf is empty (they go to Reorder now),
          or what&apos;s there. Products counted over {STALE_DAYS} days ago come back. Start opens a normal count; nothing reaches Erply
          until it&apos;s reviewed and applied.
        </p>

        {!plan ? (
          <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Couldn&apos;t load the plan. Please reload.</p>
        ) : (
          <>
            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-gray-200 bg-white p-4">
                <div className="text-2xl font-bold text-gray-900">{pct(plan.coverage)}</div>
                <div className="text-xs text-gray-600">of sales value on known stock now</div>
              </div>
              <div className="rounded-lg border border-gray-200 bg-white p-4">
                <div className="text-2xl font-bold text-green-800">{pct(after5)}</div>
                <div className="text-xs text-gray-600">after the next {next5.length} session{next5.length === 1 ? '' : 's'}</div>
              </div>
              <div className="rounded-lg border border-gray-200 bg-white p-4">
                <div className="text-2xl font-bold text-gray-900">{n(plan.toCount)}</div>
                <div className="text-xs text-gray-600">selling products to count ({n(plan.shelfChecks)} shelf checks) in {n(plan.sessions.length)} sessions</div>
              </div>
            </div>
            <p className="mt-3 text-sm text-gray-700">
              {reach(0.8) > 0 && <>80% after {reach(0.8)} session{reach(0.8) === 1 ? '' : 's'}. </>}
              {reach(0.95) > 0 && <>95% after {reach(0.95)}. </>}
              {plan.paceSeconds != null
                ? <>Measured pace: about {Math.round(plan.paceSeconds)} seconds a product.</>
                : <>Time per session shows once a few counts are done.</>}
            </p>

            {plan.openCounts.length > 0 && (
              <section className="mt-6">
                <h2 className="text-lg font-semibold text-gray-900">In progress</h2>
                <p className="text-sm text-gray-600">{n(plan.onOpenCount)} product{plan.onOpenCount === 1 ? ' is' : 's are'} on these counts and left out of the plan until they&apos;re applied.</p>
                <ul className="mt-2 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
                  {plan.openCounts.map((c) => (
                    <li key={c.id}>
                      <Link href={`/admin/count/${c.id}`} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm hover:bg-gray-50">
                        <span className="font-medium text-gray-900">{c.label}</span>
                        <span className="text-gray-600">{n(c.products)} products · {c.status === 'open' ? 'counting' : 'ready to review'}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="mt-6">
              <h2 className="text-lg font-semibold text-gray-900">Sessions, best first</h2>
              <div className="mt-2 overflow-x-auto rounded-lg border border-gray-200 bg-white">
                <table className="min-w-full">
                  <caption className="sr-only">Count sessions, best first</caption>
                  <thead className="bg-gray-50">
                    <tr>
                      <th scope="col" className={`${th} text-right`}>#</th>
                      <th scope="col" className={th}>Session</th>
                      <th scope="col" className={`${th} text-right`}>Products</th>
                      <th scope="col" className={`${th} text-right`}>Adds</th>
                      <th scope="col" className={`${th} text-right`}>Known after</th>
                      <th scope="col" className={th}><span className="sr-only">Start</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {plan.sessions.slice(0, SHOWN).map((s, i) => {
                      const top = s.productIds.slice(0, 3).map((id) => plan!.products.get(id)?.name).filter(Boolean).join(', ')
                      return (
                        <tr key={s.label}>
                          <td className={`${td} text-right text-gray-600`}>{i + 1}</td>
                          <td className={td}>
                            <span className="font-medium text-gray-900">{s.label}</span>
                            {s.kind === 'shelf' && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">shows 0</span>}
                            {s.parts > 1 && <span className="ml-2 text-xs text-gray-600">part {s.part} of {s.parts}</span>}
                            <span className="mt-0.5 block max-w-xl truncate text-xs text-gray-600">{top}{s.productIds.length > 3 ? ', …' : ''}</span>
                          </td>
                          <td className={`${td} text-right`}>{n(s.productIds.length)}</td>
                          <td className={`${td} text-right`}>{sharePct(s.valuePerDay, plan!.totalValue)}</td>
                          <td className={`${td} text-right`}>{pct(s.coverageAfter)}</td>
                          <td className={`${td} text-right`}><StartSessionButton label={s.label} productIds={s.productIds} /></td>
                        </tr>
                      )
                    })}
                    {plan.sessions.length === 0 && (
                      <tr><td colSpan={6} className="px-3 py-6 text-center text-sm text-gray-600">Nothing to count: every selling product is on known stock.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              {rest.length > 0 && (
                <p className="mt-2 text-sm text-gray-600">
                  {n(rest.length)} more session{rest.length === 1 ? '' : 's'} ({n(rest.reduce((t, s) => t + s.productIds.length, 0))} products) add the
                  last {sharePct(rest.reduce((t, s) => t + s.valuePerDay, 0), plan.totalValue)}; they move up as these are done.
                </p>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  )
}
