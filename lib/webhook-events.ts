// Outbound webhook constants and types (migration 0113), safe for the browser:
// the admin page imports these. The sending side is lib/webhooks.ts.

export const ORDER_EVENTS = ['order.created', 'order.status_changed', 'order.shipped'] as const
export type OrderEvent = (typeof ORDER_EVENTS)[number]
export type WebhookEvent = OrderEvent | 'ping'
export const EVENT_LABEL: Record<OrderEvent, string> = {
  'order.created': 'Order placed',
  'order.status_changed': 'Order status changed',
  'order.shipped': 'Order shipped (tracking added)',
}

export interface Endpoint {
  id: string
  url: string
  description: string | null
  events: string[]
  secret: string
  active: boolean
  created_at: string
}

export interface Delivery {
  id: string
  endpoint_id: string
  event: string
  order_id: string | null
  payload: unknown
  status: 'pending' | 'sent' | 'failed'
  http_status: number | null
  error: string | null
  attempts: number
  created_at: string
  last_attempt_at: string | null
}
