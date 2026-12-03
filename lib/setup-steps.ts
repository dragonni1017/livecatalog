import type { getAdminClient } from '@/lib/supabase'

// "Your setup steps" on /admin: one-off steps only a person can do (apply a
// migration, set a Vercel variable, press a button once), detected from the
// live state so each disappears by itself once done. Added 2026-12-03, when a
// day's work left ~8 such steps scattered through chat.
//
// setupSteps is pure (tests/setup-steps.test.ts); loadSetupInputs reads the
// tables and which env vars are SET (never their values).
// When a new PR needs a step like this, add it here.

type Db = ReturnType<typeof getAdminClient>

/** Tables whose migration must be applied by hand in the SQL editor. */
export const MIGRATION_TABLES: { migration: string; table: string }[] = [
  { migration: '0086_erply_customers', table: 'erply_customers' },
  { migration: '0087_email_log', table: 'email_log' },
  { migration: '0088_customer_sync_skips', table: 'customer_sync_skips' },
  { migration: '0089_job_runs', table: 'job_runs' },
  { migration: '0090_job_locks', table: 'job_locks' },
]

export interface SetupInputs {
  missingMigrations: string[]
  /** The latest show/hide run was refused (over its limit): what it wanted to do. */
  wooRefused: { publish: number; draft: number } | null
  erplyCustomersCopied: boolean
  skipListSeeded: boolean
  testEmailSent: boolean
  emailFallbackRecent: number
  readinessRan: boolean
  env: { syncCustomers: boolean; webhookToken: boolean; adminTotp: boolean }
}

export interface SetupStep {
  id: string
  title: string
  how: string
  href?: string
  /** Recommended but not required; listed under "Optional". */
  optional?: boolean
}

export function setupSteps(i: SetupInputs): SetupStep[] {
  const steps: SetupStep[] = []
  for (const m of i.missingMigrations) {
    steps.push({ id: `migration-${m}`, title: `Apply migration ${m}`, how: `Paste supabase/migrations/${m}.sql into the Supabase SQL editor and run it. This step clears once the table exists.` })
  }
  if (i.wooRefused) {
    const what = [i.wooRefused.publish ? `publish ${i.wooRefused.publish}` : '', i.wooRefused.draft ? `hide ${i.wooRefused.draft}` : ''].filter(Boolean).join(' and ')
    steps.push({ id: 'woo-apply-anyway', title: `Approve ly-usa.com changes: ${what} products`, how: 'The hourly show/hide job stops when a run would change more than its limit, and asks again every hour. If the numbers are expected, press Apply anyway.', href: '/admin/sync' })
  }
  if (!i.erplyCustomersCopied && !i.missingMigrations.some((m) => m.startsWith('0086'))) {
    steps.push({ id: 'erply-customers-refresh', title: 'Load the customer list from Erply', how: 'Press Refresh from Erply on Customer tiers (about 15 seconds).', href: '/admin/customer-tiers' })
  }
  if (i.emailFallbackRecent > 0) {
    steps.push({ id: 'email-sender', title: 'Fix the email sender', how: `${i.emailFallbackRecent} emails this week went from the mailbox because the mail server refuses SALES_ALERT_FROM. In Vercel, set SALES_ALERT_FROM to the mailbox address (or make it a Titan alias), redeploy, then Send test email.`, href: '/admin/emails' })
  } else if (!i.testEmailSent && !i.missingMigrations.some((m) => m.startsWith('0087'))) {
    steps.push({ id: 'email-test', title: 'Send a test email', how: 'Checks that order emails reach customers. Press Send test email; amber means the sender needs fixing.', href: '/admin/emails' })
  }
  if (!i.readinessRan && !i.missingMigrations.some((m) => m.startsWith('0089'))) {
    steps.push({ id: 'readiness-run', title: 'Run the Erply readiness check once', how: 'It runs by itself every Monday; Run now gives the dashboard a result before then.', href: '/admin/erply-readiness' })
  }
  if (!i.env.syncCustomers) {
    if (!i.skipListSeeded && !i.missingMigrations.some((m) => m.startsWith('0088'))) {
      steps.push({ id: 'skip-list-seed', title: 'Seed the customer-sync skip list', how: 'Run: node data/customer-sync/seed-sync-skips.mjs --apply (the sync refuses to run while it is empty).' })
    }
    steps.push({ id: 'customer-sync-on', title: 'Turn on the customer sync', how: 'In Vercel (Production) set SYNC_CUSTOMERS_ENABLED to true, then redeploy. It runs daily at 09:00 UTC; leave SYNC_CUSTOMERS_CREATE_WOO unset unless new ly-usa.com accounts should get a welcome email.' })
  }
  if (!i.env.adminTotp) {
    steps.push({ id: 'admin-2fa', title: 'Turn on two-factor for admin', how: 'Admin sign-in is password-only. Follow 2FA setup, set ADMIN_TOTP_SECRET in Vercel, redeploy.', href: '/admin/2fa-setup', optional: true })
  }
  if (!i.env.webhookToken) {
    steps.push({ id: 'erply-webhook', title: 'Live stock from Erply register sales', how: 'Set ERPLY_WEBHOOK_TOKEN in Vercel (a random string), redeploy, and in Erply send sales and inventory events to https://lyusa.app/api/webhooks/erply?token=<that string>. Without it, register sales reach lyusa.app at the nightly sync.', optional: true })
  }
  return steps
}

/** Reads the live state. A table that can't be read counts as its migration missing. */
export async function loadSetupInputs(db: Db, env: Record<string, string | undefined> = process.env): Promise<SetupInputs> {
  const missingMigrations: string[] = []
  await Promise.all(MIGRATION_TABLES.map(async ({ migration, table }) => {
    // Not head:true: a HEAD request hides the error (CLAUDE.md).
    const { error } = await db.from(table).select('*').limit(1)
    if (error) missingMigrations.push(migration)
  }))
  missingMigrations.sort()
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString()
  const [woo, customers, skips, testMail, fallback, readiness] = await Promise.all([
    db.from('woo_visibility_runs').select('status, to_publish, to_draft').order('started_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('erply_customers').select('customer_id').limit(1),
    db.from('customer_sync_skips').select('email').limit(1),
    db.from('email_log').select('id').eq('kind', 'test').limit(1),
    db.from('email_log').select('id').eq('status', 'sent_fallback').gte('sent_at', weekAgo).limit(100),
    db.from('job_runs').select('id').eq('job', 'erply_readiness').limit(1),
  ])
  const w = woo.data as { status: string; to_publish: number; to_draft: number } | null
  return {
    missingMigrations,
    wooRefused: w?.status === 'refused' ? { publish: w.to_publish ?? 0, draft: w.to_draft ?? 0 } : null,
    erplyCustomersCopied: (customers.data?.length ?? 0) > 0,
    skipListSeeded: (skips.data?.length ?? 0) > 0,
    testEmailSent: (testMail.data?.length ?? 0) > 0,
    emailFallbackRecent: fallback.data?.length ?? 0,
    readinessRan: (readiness.data?.length ?? 0) > 0,
    env: {
      syncCustomers: env.SYNC_CUSTOMERS_ENABLED === 'true',
      webhookToken: !!env.ERPLY_WEBHOOK_TOKEN,
      adminTotp: !!env.ADMIN_TOTP_SECRET,
    },
  }
}
