// check-erply-readiness.mts
// Run with: node scripts/check-erply-readiness.mts [--examples=N]
//
// REPORT ONLY: reads Erply and the catalog, writes nothing anywhere (not even
// job_runs; the weekly cron and Run now on /admin/erply-readiness record
// theirs). The checks live in lib/erply-readiness.ts.

import { config } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { runErplyReadiness } from '../lib/erply-readiness.ts'

config({ path: '.env.local', quiet: true })
const examples = Number(process.argv.find((a) => a.startsWith('--examples='))?.slice(11) ?? 5)
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const report = await runErplyReadiness(db, { examples })
console.log(report.lines.join('\n'))
