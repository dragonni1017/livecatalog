import Link from 'next/link'
import type { Metadata } from 'next'
import PrintButton from '@/components/admin/PrintButton'
import { DAILY, SIGN_IN, TASKS, type RepStep } from '@/lib/rep-guide'

export const metadata: Metadata = { title: 'Quick start' }

export const dynamic = 'force-static'

// The rep quick start: one printable page (Print / Save as PDF). Static text
// from lib/rep-guide.ts; every link is a real page.

function StepText({ s }: { s: RepStep }) {
  if (!s.href || !s.link || !s.text.includes(s.link)) return <>{s.text}</>
  const [before, after] = s.text.split(s.link)
  return <>{before}<Link href={s.href} className="font-semibold text-red-600 hover:underline">{s.link}</Link>{after}</>
}

export default function RepGuidePage() {
  return (
    <div className="min-h-screen bg-gray-50 print:bg-white">
      <div className="mx-auto max-w-3xl px-4 py-8 print:max-w-none print:px-0 print:py-0">
        <div className="flex items-start justify-between gap-4 print:hidden">
          <Link href="/rep" className="text-sm text-gray-500 hover:text-gray-700">← Rep Account</Link>
          <PrintButton />
        </div>
        <h1 className="mt-2 text-2xl font-bold text-gray-900 print:mt-0 print:text-xl">Rep quick start</h1>
        <p className="mt-1 text-sm text-gray-600 print:text-xs">L &amp; Y USA · lyusa.app · everything a rep does on the site, on one page.</p>

        <div className="mt-5 grid gap-4 sm:grid-cols-2 print:mt-3 print:grid-cols-2 print:gap-3">
          <section className="rounded-xl border border-gray-200 bg-white p-4 print:p-2" aria-labelledby="signin-h">
            <h2 id="signin-h" className="text-base font-bold text-gray-900 print:text-sm">Sign in</h2>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-gray-800 print:text-xs">
              {SIGN_IN.map((s) => <li key={s.text}><StepText s={s} /></li>)}
            </ol>
          </section>
          <section className="rounded-xl border border-gray-200 bg-white p-4 print:p-2" aria-labelledby="daily-h">
            <h2 id="daily-h" className="text-base font-bold text-gray-900 print:text-sm">Every day (5 minutes)</h2>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-gray-800 print:text-xs">
              {DAILY.map((s) => <li key={s.text}><StepText s={s} /></li>)}
            </ol>
          </section>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2 print:grid-cols-2 print:gap-3">
          {TASKS.map((t) => (
            <section key={t.id} id={t.id} className="break-inside-avoid rounded-xl border border-gray-200 bg-white p-4 print:p-2" aria-labelledby={`${t.id}-h`}>
              <h2 id={`${t.id}-h`} className="text-base font-bold text-gray-900 print:text-sm">{t.title}</h2>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-gray-800 print:text-xs">
                {t.steps.map((s) => <li key={s.text}><StepText s={s} /></li>)}
              </ol>
              {t.note && <p className="mt-2 text-xs text-gray-600">{t.note}</p>}
            </section>
          ))}
        </div>

        <p className="mt-4 text-xs text-gray-600 print:mt-2">Questions or something not working: tell the office. This page: lyusa.app/rep/guide</p>
      </div>
    </div>
  )
}
