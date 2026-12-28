/** What is still missing before the customer can move on / place the order, so the screen can point at the exact field (not a vague popup). */
export type MissingField = 'address' | 'walletCode';

export function missingForPayment(o: { addressId: string | null }): MissingField[] {
  return o.addressId ? [] : ['address'];
}

export function missingForPlace(o: { walletAmount: number; walletCodeReady: boolean }): MissingField[] {
  return o.walletAmount > 0 && !o.walletCodeReady ? ['walletCode'] : [];
}
