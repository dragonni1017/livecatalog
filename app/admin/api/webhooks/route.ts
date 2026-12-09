import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { checkWebhookUrl, cleanEvents, isMissingTable, newSecret, resendDelivery, sendTest } from '@/lib/webhooks'

export const dynamic = 'force-dynamic'

// Outbound webhook endpoints (migration 0113, lib/webhooks.ts). Under /admin,
// so middleware already requires the admin login and two-factor.
//   GET    -> { endpoints, deliveries }            (last 50 deliveries)
//   POST   { url, description?, events }           add (secret made here)
//   POST   { action: 'test', id } | { action: 'resend', deliveryId }
//   PATCH  { id, active? , events?, rotateSecret? }
//   DELETE { id }

const UUID = /^[0-9a-f-]{36}$/i
const unavailable = () => NextResponse.json({ error: 'Run migration 0113_order_webhooks.sql in the Supabase SQL editor first.' }, { status: 503 })

export async function GET() {
  const db = getAdminClient()
  const eps = await db.from('webhook_endpoints').select('id, url, description, events, secret, active, created_at').order('created_at')
  if (isMissingTable(eps.error)) return unavailable()
  if (eps.error) return NextResponse.json({ error: eps.error.message }, { status: 500 })
  const dels = await db
    .from('webhook_deliveries')
    .select('id, endpoint_id, event, order_id, status, http_status, error, attempts, created_at, last_attempt_at')
    .order('created_at', { ascending: false })
    .limit(50)
  return NextResponse.json({ endpoints: eps.data ?? [], deliveries: dels.data ?? [] })
}

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
  const db = getAdminClient()
  const by = await getActorEmail()

  if (body.action === 'test' || body.action === 'resend') {
    const id = String(body.action === 'test' ? body.id : body.deliveryId)
    if (!UUID.test(id)) return NextResponse.json({ error: 'Which one?' }, { status: 400 })
    const r = body.action === 'test' ? await sendTest(db, id) : await resendDelivery(db, id)
    if (!r) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
    return NextResponse.json({ ok: r.ok, status: r.status, error: r.error })
  }

  const url = checkWebhookUrl(body.url)
  if ('error' in url) return NextResponse.json({ error: url.error }, { status: 400 })
  const events = cleanEvents(body.events)
  if (!events.length) return NextResponse.json({ error: 'Pick at least one event.' }, { status: 400 })
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 200) || null : null
  const { data, error } = await db
    .from('webhook_endpoints')
    .insert({ url: url.url, description, events, secret: newSecret(), active: true, created_by: by })
    .select('id, url, description, events, secret, active, created_at')
    .single()
  if (isMissingTable(error)) return unavailable()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  await logAudit({ action: 'webhook_endpoint_added', entity_type: 'webhook_endpoint', entity_id: data.id, entity_label: url.url, new_value: events.join(', '), performed_by: by })
  return NextResponse.json({ endpoint: data })
}

export async function PATCH(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const id = typeof body?.id === 'string' ? body.id : ''
  if (!UUID.test(id)) return NextResponse.json({ error: 'Which endpoint?' }, { status: 400 })
  const patch: Record<string, unknown> = {}
  if (typeof body!.active === 'boolean') patch.active = body!.active
  if (body!.events !== undefined) {
    const events = cleanEvents(body!.events)
    if (!events.length) return NextResponse.json({ error: 'Pick at least one event.' }, { status: 400 })
    patch.events = events
  }
  if (body!.rotateSecret === true) patch.secret = newSecret()
  if (!Object.keys(patch).length) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 })
  const db = getAdminClient()
  const { data, error } = await db.from('webhook_endpoints').update(patch).eq('id', id).select('id, url, description, events, secret, active, created_at')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data?.length) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const what = [patch.active !== undefined ? (patch.active ? 'turned on' : 'turned off') : null, patch.events ? `events: ${(patch.events as string[]).join(', ')}` : null, patch.secret ? 'new secret' : null].filter(Boolean).join('; ')
  await logAudit({ action: 'webhook_endpoint_changed', entity_type: 'webhook_endpoint', entity_id: id, entity_label: data[0].url, new_value: what, performed_by: await getActorEmail() })
  return NextResponse.json({ endpoint: data[0] })
}

export async function DELETE(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const id = typeof body?.id === 'string' ? body.id : ''
  if (!UUID.test(id)) return NextResponse.json({ error: 'Which endpoint?' }, { status: 400 })
  const db = getAdminClient()
  const { data, error } = await db.from('webhook_endpoints').delete().eq('id', id).select('url')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data?.length) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  await logAudit({ action: 'webhook_endpoint_removed', entity_type: 'webhook_endpoint', entity_id: id, entity_label: data[0].url, performed_by: await getActorEmail() })
  return NextResponse.json({ ok: true })
}
