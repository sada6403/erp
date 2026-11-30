/** Customer order statuses, in the order an order normally moves through them. */
export const ORDER_FLOW = ['pending', 'confirmed', 'processing', 'preparing', 'ready_for_delivery', 'dispatched', 'in_transit', 'delivered']
export const ALL_STATUSES = [...ORDER_FLOW, 'cancelled', 'returned']
export const CLOSED_STATUSES = ['delivered', 'cancelled', 'returned']
export const CONVERTIBLE_STATUSES = ['confirmed', 'processing', 'preparing', 'ready_for_delivery']

export const statusLabel = (status: string) => status.replace(/_/g, ' ')

/** The status one step on, or null when the order is delivered or closed. */
export function nextStatus(status: string): string | null {
  const i = ORDER_FLOW.indexOf(status)
  return i >= 0 ? ORDER_FLOW[i + 1] ?? null : null
}

export const orderMoney = (value: unknown) => `Rs.${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
