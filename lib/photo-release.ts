// Showing products that were hidden only for want of a photo (migration 0104,
// products.awaiting_photo). Once such a product has a photo AND a price (and
// isn't also awaiting_price), it goes on the storefront and the flag clears.
// Called by every screen that sets a photo, and by the daily sync for photos
// that arrive any other way (a script, the Erply sync).
//
// Never shows a product hidden by hand: any deliberate visibility change
// clears awaiting_photo (the /admin/products toggle, Ready to show). Never
// shows a $0 product (lib/visibility-guard.ts): the UPDATE itself requires
// price > 0, so a price zeroed in between is skipped, not shown. Never shows
// one whose photo failed the automatic check (lib/photo-check.ts: doesn't
// load, can't be read, tiny, blank): it stays hidden and is listed in `held`.
import { logAudit } from '@/lib/audit'
import { photoBlocks } from '@/lib/photo-check'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export interface ShownForPhoto {
  id: string
  sku: string
  name: string
}

export interface HeldForPhoto extends ShownForPhoto {
  /** Why the photo keeps it hidden. */
  reason: string
}

/** Migration 0104 not applied yet: the awaiting_photo column doesn't exist. */
export function isMissingAwaitingPhoto(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  return (error.code === '42703' || error.code === 'PGRST204') && /awaiting_photo/.test(error.message ?? '')
}

interface Candidate {
  id: string
  sku: string
  name: string | null
  image_url: string | null
}

/**
 * Shows every product that is waiting only for a photo and now has one.
 * `ids` limits it to those products (the ones a screen just gave photos);
 * without it, all of them (the daily catch-up). Before migration 0104 it
 * does nothing and says so (`unavailable`).
 */
export async function releasePhotoHolds(
  db: Db,
  opts: { ids?: string[]; actor: string },
): Promise<{ shown: ShownForPhoto[]; held: HeldForPhoto[]; unavailable?: boolean }> {
  if (opts.ids && opts.ids.length === 0) return { shown: [], held: [] }
  const found: Candidate[] = []
  const chunks = opts.ids ? Array.from({ length: Math.ceil(opts.ids.length / 200) }, (_, i) => opts.ids!.slice(i * 200, i * 200 + 200)) : [null]
  for (const chunk of chunks) {
    for (let from = 0; ; from += 1000) {
      let q = db
        .from('products')
        .select('id, sku, name, image_url')
        .eq('awaiting_photo', true)
        .eq('manually_hidden', true)
        .eq('is_active', true)
        .eq('awaiting_price', false)
        .gt('price_cents', 0)
        .not('image_url', 'is', null)
      if (chunk) q = q.in('id', chunk)
      const { data, error } = await q.order('id').range(from, from + 999)
      if (isMissingAwaitingPhoto(error)) return { shown: [], held: [], unavailable: true }
      if (error) throw new Error(`photo release lookup failed: ${error.message}`)
      found.push(...((data ?? []) as Candidate[]))
      if ((data ?? []).length < 1000) break
    }
  }
  const withPhoto = found.filter((p) => (p.image_url ?? '').trim())
  const blocked = await photoBlocks(db, withPhoto.map((p) => ({ id: p.id, sku: p.sku, image_url: p.image_url! })))
  const held: HeldForPhoto[] = withPhoto.filter((p) => blocked.has(p.id)).map((p) => ({ id: p.id, sku: p.sku, name: p.name ?? '', reason: blocked.get(p.id)! }))
  const ready = withPhoto.filter((p) => !blocked.has(p.id))
  const shown: ShownForPhoto[] = []
  for (const p of ready) {
    const { data: written, error } = await db
      .from('products')
      .update({ manually_hidden: false, awaiting_photo: false, updated_at: new Date().toISOString() })
      .eq('id', p.id)
      .eq('awaiting_photo', true)
      .eq('manually_hidden', true)
      .eq('is_active', true)
      .eq('awaiting_price', false)
      .gt('price_cents', 0)
      .select('id')
    if (error) throw new Error(`photo release failed for ${p.sku}: ${error.message}`)
    if (!written || written.length === 0) continue // changed in between: left alone
    shown.push({ id: p.id, sku: p.sku, name: p.name ?? '' })
    await logAudit({
      action: 'product_unhidden',
      entity_type: 'product',
      entity_id: p.id,
      entity_label: p.sku,
      old_value: 'hidden (waiting for a photo)',
      new_value: 'on storefront [photo added]',
      performed_by: opts.actor,
    })
  }
  return { shown, held }
}
