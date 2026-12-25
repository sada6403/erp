// Feature switches (P6b). The server decides; the app only hides what it was told is off. Unknown (an older server, or /me not
// fetched yet) means everything is on, so nothing disappears by accident.
export type FeatureKey =
  | 'buy_for_customer' | 'add_member' | 'collections' | 'billing' | 'deliveries' | 'visits' | 'commission'
  | 'team_view' | 'targets' | 'wallet_spend' | 'wallet_checkout';

export function hasFeature(features: readonly string[] | null | undefined, key: FeatureKey | undefined): boolean {
  if (!key) return true;
  if (!features) return true;
  return features.includes(key);
}
