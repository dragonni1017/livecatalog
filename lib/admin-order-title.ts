import type { Metadata } from 'next'
import { getAdminClient } from '@/lib/supabase'

// Tab title for the order pages under /admin/orders/[id]: the order number,
// so several open orders can be told apart. On the print and packing-slip
// pages it is also the default file name when saving as PDF.
export function orderTitle(prefix: string, reference: string | null | undefined): string {
  const ref = (reference ?? '').trim() || 'Order'
  return prefix ? `${prefix} ${ref}` : ref
}

export async function orderMetadata(params: Promise<{ id: string }>, prefix = ''): Promise<Metadata> {
  const { id } = await params
  try {
    const { data } = await getAdminClient().from('order_requests').select('reference_code').eq('id', id).maybeSingle()
    return { title: orderTitle(prefix, data?.reference_code) }
  } catch {
    return { title: orderTitle(prefix, null) }
  }
}
