/** Matches what a customer types ("sg2026...", "#SG2026...", spaces) to one of their own orders. Pure. */
export const normalizeOrderNumber = (v: string): string => v.replace(/[\s#]/g, '').toUpperCase();

export function findOrderByNumber<T extends { order_number: string }>(orders: readonly T[], typed: string): T | null {
  const n = normalizeOrderNumber(typed);
  if (n.length < 3) return null;
  return orders.find((o) => normalizeOrderNumber(o.order_number) === n) ?? orders.find((o) => normalizeOrderNumber(o.order_number).endsWith(n)) ?? null;
}
