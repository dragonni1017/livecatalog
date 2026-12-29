import type { SupabaseClient } from '@supabase/supabase-js'
import { bouncedRecipients, isRecipientRejected, isSmtpConfigured, sendMail } from './email'
import { productUrl } from './qr'
import { shownQty } from './stock-display'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DB = SupabaseClient<any, 'public', any>

export async function checkBackInStockAndNotify(db: DB): Promise<{ notified: number }> {
  if (!isSmtpConfigured()) return { notified: 0 }

  // Fetch all pending requests (notified_at is null)
  const { data: requests, error } = await db
    .from('back_in_stock_requests')
    .select('id, email, product_id, product:products(name, sku, stock_qty, is_active, manually_hidden)')
    .is('notified_at', null)

  if (error) {
    console.error('[back-in-stock] fetch failed:', error.message)
    return { notified: 0 }
  }
  if (!requests?.length) return { notified: 0 }

  // Only notify for products that are back in stock AND on the storefront:
  // the email links to the product page, which 404s for hidden/inactive
  // products. Those requests stay pending until the product is shown.
  interface ProductSnap { name: string; sku: string; stock_qty: number; is_active: boolean; manually_hidden: boolean }
  const toNotify = requests.filter((r) => {
    const raw = r.product
    const p = (Array.isArray(raw) ? raw[0] : raw) as ProductSnap | null
    return p && p.stock_qty > 0 && p.is_active && !p.manually_hidden
  })
  if (!toNotify.length) return { notified: 0 }

  const now = new Date().toISOString()
  let notified = 0
  // Addresses that bounced permanently: closed without sending (notified_at
  // set, so they aren't retried on every run).
  const bounced = await bouncedRecipients(db, toNotify.map((r) => String(r.email ?? '')))

  for (const req of toNotify) {
    const raw = req.product
    const p = (Array.isArray(raw) ? raw[0] : raw) as ProductSnap
    if (bounced.has(String(req.email).trim().toLowerCase())) {
      await db.from('back_in_stock_requests').update({ notified_at: now }).eq('id', req.id)
      continue
    }
    try {
      await sendMail({ kind: 'back_in_stock',
        to: req.email,
        subject: `Back in stock: ${p.name}`,
        text:
          // Never a placeholder 1000/999 as a quantity (lib/stock-display.ts).
          `Good news — ${p.name} (${p.sku}) is back in stock${shownQty(p.stock_qty) != null ? ` with ${shownQty(p.stock_qty)} units available` : ''}.\n\n` +
          `Shop now: ${productUrl(req.product_id)}\n\n` +
          `— L & Y USA\n`,
        from: process.env.REORDER_ALERT_FROM || process.env.TITAN_SMTP_USER,
      })
      await db
        .from('back_in_stock_requests')
        .update({ notified_at: now })
        .eq('id', req.id)
      notified++
    } catch (err) {
      if (isRecipientRejected(err)) {
        await db.from('back_in_stock_requests').update({ notified_at: now }).eq('id', req.id)
        console.warn('[back-in-stock] address bounced; not retrying')
      } else {
        console.error('[back-in-stock] failed to notify', req.email, err)
      }
    }
  }

  console.log(`[back-in-stock] notified ${notified} subscriber(s)`)
  return { notified }
}
