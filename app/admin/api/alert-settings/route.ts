import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { getLowStockSettings, parseRecipients, parseThreshold, setLowStockDefaults, setLowStockEmailEnabled } from '@/lib/alert-settings'
import { logAudit } from '@/lib/audit'

// PATCH /admin/api/alert-settings (under /admin: admin login + two-factor)
//   { low_stock_email_enabled: boolean }                         on/off (0077)
//   { low_stock_threshold?: number | null, low_stock_recipients?: string | null }
//     default threshold and who gets it (0114); null = back to the env var
export async function PATCH(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
    const db = getAdminClient()
    const by = await getActorEmail()
    const before = await getLowStockSettings(db)

    if ('low_stock_email_enabled' in body) {
      const enabled = body.low_stock_email_enabled
      if (typeof enabled !== 'boolean') {
        return NextResponse.json({ error: 'low_stock_email_enabled must be a boolean' }, { status: 400 })
      }
      await setLowStockEmailEnabled(db, enabled)
      await logAudit({ action: 'low_stock_email_toggled', entity_type: 'setting', entity_label: 'Low-stock email', old_value: before.enabled ? 'on' : 'off', new_value: enabled ? 'on' : 'off', performed_by: by })
      return NextResponse.json({ ok: true })
    }

    const hasThreshold = 'low_stock_threshold' in body
    const hasRecipients = 'low_stock_recipients' in body
    if (!hasThreshold && !hasRecipients) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 })
    if (!before.editable) {
      return NextResponse.json({ error: 'Run migration 0114_low_stock_settings.sql in the Supabase SQL editor first.' }, { status: 503 })
    }
    const patch: { low_stock_threshold?: number | null; low_stock_recipients?: string | null } = {}
    if (hasThreshold) {
      const t = parseThreshold(body.low_stock_threshold)
      if ('error' in t) return NextResponse.json({ error: t.error }, { status: 400 })
      patch.low_stock_threshold = t.value
    }
    if (hasRecipients) {
      const r = parseRecipients(body.low_stock_recipients)
      if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
      patch.low_stock_recipients = r.value
    }
    await setLowStockDefaults(db, patch)
    const after = await getLowStockSettings(db)
    await logAudit({
      action: 'low_stock_settings_changed',
      entity_type: 'setting',
      entity_label: 'Low-stock alert',
      old_value: `threshold ${before.threshold}${before.thresholdFromAdmin ? '' : ' (env)'}; to ${before.recipients.join(', ') || 'nobody'}${before.recipientsFromAdmin ? '' : ' (env)'}`,
      new_value: `threshold ${after.threshold}${after.thresholdFromAdmin ? '' : ' (env)'}; to ${after.recipients.join(', ') || 'nobody'}${after.recipientsFromAdmin ? '' : ' (env)'}`,
      performed_by: by,
    })
    return NextResponse.json({ ok: true, settings: after })
  } catch (err) {
    console.error('[admin/alert-settings PATCH] error:', err)
    return NextResponse.json({ error: 'Failed to update alert settings' }, { status: 500 })
  }
}
