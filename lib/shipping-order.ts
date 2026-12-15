// What the Shippo routes need about one order: where it ships to and its
// suggested boxes (lib/shipping-parcels.ts). Server only.

import type { getAdminClient } from './supabase'
import type { ShipAddress } from './shippo'
import { suggestParcels, type ParcelProduct, type SuggestedParcel } from './shipping-parcels'

type Db = ReturnType<typeof getAdminClient>

export interface OrderForShipping {
  id: string
  reference: string
  status: string
  shipTo: ShipAddress | null
  parcels: SuggestedParcel[]
  missing: string[]
}

export async function loadOrderForShipping(db: Db, id: string): Promise<OrderForShipping | null> {
  const { data: o } = await db
    .from('order_requests')
    .select('id, reference_code, status, customer_name, customer_company, customer_email, customer_phone, ship_address1, ship_address2, ship_city, ship_state, ship_zip, ship_country')
    .eq('id', id)
    .maybeSingle()
  if (!o) return null
  const { data: items } = await db.from('order_items').select('sku, name, qty').eq('order_id', id)
  const skus = [...new Set((items ?? []).map((i) => i.sku as string))]
  const { data: prods } = skus.length
    ? await db.from('products').select('sku, name, case_length_in, case_width_in, case_height_in, case_weight_lb').in('sku', skus)
    : { data: [] }
  const bySku = new Map(((prods ?? []) as ParcelProduct[]).map((p) => [p.sku, p]))
  const { parcels, missing } = suggestParcels((items ?? []) as { sku: string; name: string; qty: number }[], bySku)

  const country = String(o.ship_country ?? '').trim().toUpperCase()
  const shipTo: ShipAddress | null = o.ship_address1 && o.ship_city && o.ship_state && o.ship_zip
    ? {
        name: String(o.customer_name ?? '').trim() || String(o.customer_company ?? '').trim(),
        company: o.customer_company ?? null,
        street1: o.ship_address1,
        street2: o.ship_address2 ?? null,
        city: o.ship_city,
        state: o.ship_state,
        zip: o.ship_zip,
        country: !country || country === 'USA' || country === 'UNITED STATES' ? 'US' : country,
        phone: o.customer_phone ?? null,
        email: o.customer_email ?? null,
      }
    : null
  return { id: o.id, reference: o.reference_code, status: o.status, shipTo, parcels, missing }
}
