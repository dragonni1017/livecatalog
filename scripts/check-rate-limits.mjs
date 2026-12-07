// Check that migration 0097 (shared rate limits) is live: calls
// hit_rate_limit() twice with a throwaway key and limit 1 (expect allowed,
// then blocked), then deletes that key. Touches nothing else.
// Run: node scripts/check-rate-limits.mjs
import { config } from 'dotenv'; config({ path: '.env.local', quiet: true })
import { createClient } from '@supabase/supabase-js'

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
const key = `check:${Date.now()}`
let failed = false
try {
  const first = await db.rpc('hit_rate_limit', { p_key: key, p_limit: 1, p_window_seconds: 60 })
  const second = await db.rpc('hit_rate_limit', { p_key: key, p_limit: 1, p_window_seconds: 60 })
  if (first.error || second.error) {
    failed = true
    console.log('FAIL  hit_rate_limit errored:', (first.error ?? second.error).message, '(is 0097 applied?)')
  } else {
    const ok = first.data === true && second.data === false
    failed = !ok
    console.log(`${ok ? 'PASS' : 'FAIL'}  first call allowed (${first.data}), second blocked (${second.data})`)
  }
  const { data: rows, error } = await db.from('rate_limit_hits').select('key').eq('key', key)
  console.log(error ? `FAIL  reading rate_limit_hits: ${error.message}` : `PASS  counter row stored (${rows.length})`)
  if (error) failed = true
} finally {
  await db.from('rate_limit_hits').delete().eq('key', key)
  const { data: left } = await db.from('rate_limit_hits').select('key').eq('key', key)
  console.log(`cleanup: test key ${left?.length ? 'NOT removed' : 'removed'}`)
}
process.exit(failed ? 1 : 0)
