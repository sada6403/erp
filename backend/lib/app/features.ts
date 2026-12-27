// App feature switches (P6b). Pure: no imports, so the tests and the mobile app can use the same rules.
//
// The catalogue lives in CODE. Every feature starts ON for everyone. An admin can only RESTRICT: switch a feature off for a whole role
// (app_role_features) or for one person (app_user_feature_overrides). Nothing here, and nothing an admin can do, GRANTS a feature: a
// person only ever has features of roles they already hold, and a switched-off role or person is off, whatever else says on.
export type FeatureGroup = 'agent' | 'manager' | 'smartbuy' | 'customer'

export const FEATURES = {
  agent: ['buy_for_customer', 'add_member', 'collections', 'billing', 'deliveries', 'visits', 'commission'],
  manager: ['team_view', 'targets'],
  smartbuy: ['wallet_spend'],
  customer: ['wallet_checkout'],
} as const satisfies Record<FeatureGroup, readonly string[]>

export type FeatureKey = typeof FEATURES[FeatureGroup][number]
export const GROUPS = Object.keys(FEATURES) as FeatureGroup[]
export const ALL_FEATURES: FeatureKey[] = GROUPS.flatMap(g => [...FEATURES[g]]) as FeatureKey[]

/** The app role a group belongs to. Management features belong to agents (the server decides who is a manager from the sales team). */
export const GROUP_APP_ROLE: Record<FeatureGroup, 'agent' | 'smartbuy' | 'customer'> = { agent: 'agent', manager: 'agent', smartbuy: 'smartbuy', customer: 'customer' }

export const groupOf = (f: string): FeatureGroup | null => GROUPS.find(g => (FEATURES[g] as readonly string[]).includes(f)) ?? null
export const isFeature = (f: unknown): f is FeatureKey => typeof f === 'string' && groupOf(f) !== null
export const isGroup = (g: unknown): g is FeatureGroup => typeof g === 'string' && (GROUPS as string[]).includes(g)

/** Which features a person with these app roles can have at all (before any switch is applied). */
export function featuresOfRoles(roles: readonly string[]): FeatureKey[] {
  return GROUPS.filter(g => roles.includes(GROUP_APP_ROLE[g])).flatMap(g => [...FEATURES[g]]) as FeatureKey[]
}

export type Restrictions = {
  /** features switched off for a whole group (role), from app_role_features */
  role: ReadonlySet<string>
  /** features switched off for this one person, from app_user_feature_overrides */
  user: ReadonlySet<string>
}
export const NO_RESTRICTIONS: Restrictions = { role: new Set(), user: new Set() }

/** The features a person can use right now: their roles' features, minus anything restricted for the role or for them. */
export function effectiveFeatures(roles: readonly string[], r: Restrictions = NO_RESTRICTIONS): FeatureKey[] {
  return featuresOfRoles(roles).filter(f => !r.role.has(f) && !r.user.has(f))
}
export const hasFeature = (roles: readonly string[], feature: FeatureKey, r: Restrictions = NO_RESTRICTIONS): boolean => effectiveFeatures(roles, r).includes(feature)
