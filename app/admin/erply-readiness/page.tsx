import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { isIntegrationProblem, type ReadinessReport } from '@/lib/erply-readiness'
import { READINESS_JOB } from '@/lib/erply-readiness-run'
import RunReadinessButton from '@/components/admin/RunReadinessButton'

export const dynamic = 'force-dynamic'

// Erply readiness (lib/erply-readiness.ts): the latest weekly check, and the
// products the register can't sell properly. The lists read the catalog, which
// the nightly Erply sync keeps in step with Erply's price, barcode and stock.

interface Product {
  id: string
  sku: string
  name: string
  stock_qty: number | null
  price_cents: number
  held_price_cents: number | null
  case_price_cents: number | null
  barcode: string | null
  manually_hidden: boolean
}

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short' })
const money = (c: number | null) => (c == null ? '—' : `$${(c / 100).toFixed(2)}`)

export default async function ErplyReadinessPage() {
  const db = getAdminClient()
  const [run, products] = await Promise.all([
    db.from('job_runs').select('started_at, status, message, details').eq('job', READINESS_JOB).order('started_at', { ascending: false }).limit(1).maybeSingle(),
    (async () => {
      const out: Product[] = []
      for (let from = 0; ; from += 1000) {
        const { data, error } = await db.from('products').select('id, sku, name, stock_qty, price_cents, held_price_cents, case_price_cents, barcode, manually_hidden').eq('is_active', true).order('sku').range(from, from + 999)
        if (error) throw new Error(error.message)
        out.push(...((data ?? []) as Product[]))
        if (!data || data.length < 1000) break
      }
      return out
    })(),
  ])
  const last = run.data as { started_at: string; status: string; message: string | null; details: (ReadinessReport & { performedBy?: string }) | null } | null
  const report = last?.details?.problems ? last.details : null

  const zeroPriced = products.filter((p) => !p.case_price_cents && (p.stock_qty ?? 0) > 0)
  const noBarcode = products.filter((p) => !p.barcode && !p.manually_hidden)
  const held = products.filter((p) => p.held_price_cents != null)

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-6xl mx-auto px-4 py-10">
        <Link href="/admin" className="text-sm text-gray-500 hover:text-gray-700">← Back to Dashboard</Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Erply Readiness</h1>
            <p className="mt-1 max-w-3xl text-sm text-gray-500">
              A read-only check of Erply every Monday: account setup, prices on every price list, stock, customers, and whether
              lyusa.app agrees with Erply. Red on the dashboard only when the integration itself breaks (a price list out of step,
              the catalog disagreeing with Erply); the rest is listed here as work to do.
            </p>
          </div>
          <RunReadinessButton />
        </div>

        <section className="mt-6 rounded-xl border border-gray-200 bg-white px-4 py-4">
          {!last ? (
            <p className="text-sm text-gray-500">No check recorded yet. Run now, or wait for Monday&apos;s. If this stays empty, apply migration 0089.</p>
          ) : (
            <>
              <p className="text-sm text-gray-700">
                Last check {when(last.started_at)}{last.details?.performedBy ? ` (${last.details.performedBy})` : ''}: {last.message}
              </p>
              {report && (
                <>
                  {report.problems.length > 0 && (
                    <ul className="mt-3 space-y-1 text-sm">
                      {report.problems.map((p) => (
                        <li key={p.key} className={isIntegrationProblem(p.key) ? 'text-red-700' : 'text-amber-800'}>
                          {isIntegrationProblem(p.key) ? '✗' : '•'} {p.text}
                        </li>
                      ))}
                    </ul>
                  )}
                  {report.notes.length > 0 && (
                    <ul className="mt-2 space-y-1 text-sm text-gray-600">
                      {report.notes.map((n) => <li key={n}>! {n}</li>)}
                    </ul>
                  )}
                  <details className="mt-3">
                    <summary className="cursor-pointer text-xs text-gray-500">Full report</summary>
                    <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded bg-gray-50 p-3 text-xs text-gray-700">{report.lines.join('\n')}</pre>
                  </details>
                </>
              )}
            </>
          )}
        </section>

        <List
          title={`Would ring up at $0: ${zeroPriced.length}`}
          note="In stock in Erply but no Erply price, so a register sale charges nothing. A price goes in through QuickBooks (then QuickBooks changes) or Price review."
          rows={zeroPriced}
          cols={(p) => [`stock ${p.stock_qty}`, p.manually_hidden ? 'hidden' : 'shown']}
        />
        <List
          title={`Shown on lyusa.app with no barcode: ${noBarcode.length}`}
          note="Can't be scanned at the register. Add the barcode on Products & stock (Erply first, then the catalog)."
          rows={noBarcode}
          cols={(p) => [`stock ${p.stock_qty ?? 0}`, money(p.price_cents)]}
        />
        <List
          title={`lyusa.app price held off the Erply rule: ${held.length}`}
          note="lyusa.app charges the held price; an Erply register charges the rule (case ×2). Each hold clears itself once Erply matches. Decide on Price review."
          rows={held}
          cols={(p) => [`lyusa.app ${money(p.held_price_cents)}`, `case ${money(p.case_price_cents)}`]}
        />
      </div>
    </div>
  )
}

function List({ title, note, rows, cols }: { title: string; note: string; rows: Product[]; cols: (p: Product) => string[] }) {
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
      <p className="mt-1 max-w-3xl text-sm text-gray-500">{note}</p>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-gray-400">None.</p>
      ) : (
        <details className="mt-2" open={rows.length <= 40}>
          <summary className="cursor-pointer text-sm text-red-600">Show {rows.length}</summary>
          <div className="mt-2 overflow-x-auto rounded-xl border border-gray-200 bg-white">
            <table className="w-full text-left text-sm">
              <tbody className="divide-y divide-gray-100">
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td className="px-3 py-1.5 font-mono text-xs">
                      <Link href={`/admin/products?q=${encodeURIComponent(p.sku)}`} className="text-red-600 hover:underline">{p.sku}</Link>
                    </td>
                    <td className="px-3 py-1.5 text-gray-800">{p.name}</td>
                    {cols(p).map((c, i) => <td key={i} className="px-3 py-1.5 whitespace-nowrap text-xs text-gray-500">{c}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  )
}
