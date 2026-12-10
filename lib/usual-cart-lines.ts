// Cart lines for "Usually buys" (rep) and "Buy again" (buyer): one of each
// product's default unit (pack when it has one), priced 0 until the cart
// reprices them for the session, like a resumed saved order.

import { defaultUnit, piecesPer, unitSizes } from '@/lib/order-units'
import { stripCsSuffix } from '@/lib/pack'
import type { CartItem } from '@/lib/types'
import type { UsualProduct } from '@/lib/usually-buys'

export function cartLinesFromUsual(rows: { product: Pick<UsualProduct, 'id' | 'sku' | 'name' | 'image_url'> }[]): CartItem[] {
  return rows.map(({ product: p }) => {
    const sizes = unitSizes(p.name)
    const unit = defaultUnit(sizes)
    return {
      productId: p.id,
      sku: p.sku,
      name: stripCsSuffix(p.name),
      priceCents: 0,
      imageUrl: p.image_url,
      qty: piecesPer(unit, sizes),
      ...(unit !== 'pc' ? { unit, unitSize: piecesPer(unit, sizes) } : {}),
    }
  })
}

