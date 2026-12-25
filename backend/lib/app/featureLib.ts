// Feature switches (P6b): load a person's restrictions, enforce a feature on a route, and the admin side (grid + per-person overrides, audited).
// RESTRICT ONLY: the catalogue is in code (./features), everything is on by default, and no function here can grant a feature.
import { randomUUID } from 'crypto'
import { fail } from './http'
import {
  ALL_FEATURES, FEATURES, GROUPS, effectiveFeatures, featuresOfRoles, groupOf, isFeature, isGroup,
  type FeatureGroup, type FeatureKey, type Restrictions,
} from './features'

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }
type Row = Record<string, unknown>
export type FeatureActor = { userId: string; roles: readonly string[] }

/** app_users.roles is a JSON array (older rows may be comma text). */
export function parseRoles(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String)
  const t = String(v ?? '').trim()
  if (!t) return []
  try { const j = JSON.parse(t); if (Array.isArray(j)) return j.map(String) } catch { /* comma text */ }
  return t.split(',').map(r => r.trim()).filter(Boolean)
}

const noTable = (e: unknown) => /ER_NO_SUCH_TABLE|doesn't exist/i.test(String((e as { code?: string; message?: string })?.code ?? '') + String((e as Error)?.message ?? ''))

/** Switched-off features for the whole role, and for this person. A shop that has not got the tables yet has nothing switched off. */
export async function loadRestrictions(db: Db, userId: string): Promise<Restrictions> {
  try {
    const [roles, users] = await Promise.all([
      db.query(`SELECT feature FROM app_role_features WHERE enabled = 0`),
      db.query(`SELECT feature FROM app_user_feature_overrides WHERE user_id = ? AND enabled = 0`, [userId]),
    ])
    const role = new Set((roles.rows as Row[]).map(r => String(r.feature)))
    // Office staff (Director / AGM, signed in through an office-staff record) have no commission: always off, nothing an admin has to set.
    const office = await db.query(`SELECT 1 FROM app_users u JOIN staff_profiles p ON p.agent_id = u.agent_id WHERE u.id = ? AND p.kind = 'office' LIMIT 1`, [userId]).catch(() => ({ rows: [] as unknown[] }))
    if (office.rows.length) role.add('commission')
    return { role, user: new Set((users.rows as Row[]).map(r => String(r.feature))) }
  } catch (e) {
    if (noTable(e)) return { role: new Set(), user: new Set() }
    throw e
  }
}

export async function featuresFor(db: Db, user: FeatureActor): Promise<FeatureKey[]> {
  return effectiveFeatures(user.roles, await loadRestrictions(db, user.userId))
}

/** 403 FEATURE_OFF when the person's own switch or their role's switch is off. */
export async function assertFeature(db: Db, user: FeatureActor, feature: FeatureKey): Promise<void> {
  if (!(await featuresFor(db, user)).includes(feature)) fail(403, 'FEATURE_OFF', 'This feature is turned off for your account. Please contact your branch.')
}

/** Can the customer behind this record (an agent buying for them) spend the wallet? Judged by the CUSTOMER'S own app account, if they have one. */
export async function memberWalletAllowed(db: Db, customerId: string): Promise<boolean> {
  const { rows } = await db.query(`SELECT id, roles FROM app_users WHERE customer_id = ? AND deleted_at IS NULL ORDER BY created_at LIMIT 1`, [customerId])
  const u = rows[0] as Row | undefined
  if (!u) return true
  const roles = parseRoles(u.roles)
  return walletAllowed(db, { userId: String(u.id), roles: roles.length ? roles : ['customer', 'smartbuy'] })
}

/** Paying with the Smart Buy wallet: needs wallet_checkout (customer role) and, for a Smart Buy member, wallet_spend as well. */
export async function walletAllowed(db: Db, user: FeatureActor): Promise<boolean> {
  const on = await featuresFor(db, user)
  const need: FeatureKey[] = []
  if (user.roles.includes('customer')) need.push('wallet_checkout')
  if (user.roles.includes('smartbuy')) need.push('wallet_spend')
  return need.every(f => on.includes(f))
}
export async function assertWalletAllowed(db: Db, user: FeatureActor): Promise<void> {
  if (!(await walletAllowed(db, user))) fail(403, 'FEATURE_OFF', 'Paying with the wallet is turned off for your account.')
}

// ── admin ────────────────────────────────────────────────────────────────────────────
async function audit(db: Db, actor: string | null, action: string, recordId: string, oldV: unknown, newV: unknown) {
  await db.query(`INSERT INTO audit_logs (id, user_id, action, table_name, record_id, old_values, new_values) VALUES (?,?,?,?,?,?,?)`,
    [randomUUID(), null, action, 'app_features', recordId, oldV == null ? null : JSON.stringify({ ...(oldV as object), by: actor }), newV == null ? null : JSON.stringify({ ...(newV as object), by: actor })])
}

/** Everything the admin page needs: the catalogue, what is switched off per role, and the per-person restrictions. */
export async function featureGrid(db: Db) {
  const [roles, overrides] = await Promise.all([
    db.query(`SELECT role_key, feature, enabled FROM app_role_features`),
    db.query(
      `SELECT o.user_id, o.feature, u.name, u.phone, u.roles FROM app_user_feature_overrides o LEFT JOIN app_users u ON u.id = o.user_id WHERE o.enabled = 0 ORDER BY u.name, o.feature LIMIT 1000`),
  ])
  const off = new Set((roles.rows as Row[]).filter(r => Number(r.enabled) === 0).map(r => `${r.role_key}:${r.feature}`))
  return {
    catalog: GROUPS.map(g => ({ group: g, features: FEATURES[g].map(f => ({ feature: f, enabled: !off.has(`${g}:${f}`) })) })),
    overrides: (overrides.rows as Row[]).map(r => ({ user_id: String(r.user_id), feature: String(r.feature), name: r.name ? String(r.name) : null, phone: r.phone ? String(r.phone) : null })),
  }
}

/** Switch a feature off (enabled=false) or back to its default (enabled=true) for a whole role. The feature must belong to that role. */
export async function setRoleFeature(db: Db, group: unknown, feature: unknown, enabled: boolean, by: string | null) {
  if (!isGroup(group) || !isFeature(feature) || groupOf(feature) !== group) fail(400, 'VALIDATION', 'That feature does not belong to that role')
  const g = group as FeatureGroup, f = feature as FeatureKey
  const cur = (await db.query(`SELECT enabled FROM app_role_features WHERE role_key = ? AND feature = ?`, [g, f])).rows[0] as Row | undefined
  const was = cur ? Number(cur.enabled) === 1 : true
  if (was === enabled) return { role: g, feature: f, enabled, changed: false }
  if (enabled) await db.query(`DELETE FROM app_role_features WHERE role_key = ? AND feature = ?`, [g, f]) // back to the default: on
  else await db.query(`INSERT INTO app_role_features (role_key, feature, enabled, updated_by) VALUES (?,?,0,?) ON DUPLICATE KEY UPDATE enabled = 0, updated_by = VALUES(updated_by)`, [g, f, by])
  await audit(db, by, enabled ? 'APP_FEATURE_ROLE_RESTORED' : 'APP_FEATURE_ROLE_RESTRICTED', `${g}:${f}`, { enabled: was }, { enabled })
  return { role: g, feature: f, enabled, changed: true }
}

/**
 * Restrict one person (restricted=true) or lift their restriction (restricted=false, which only removes the override: the person goes back
 * to whatever their role allows). There is no way to turn a feature ON for a person: the feature must be one their app roles already give them.
 */
export async function setUserFeature(db: Db, userId: string, feature: unknown, restricted: boolean, by: string | null) {
  if (!isFeature(feature)) fail(400, 'VALIDATION', 'Unknown feature')
  const f = feature as FeatureKey
  const u = (await db.query(`SELECT id, roles, name FROM app_users WHERE id = ? AND deleted_at IS NULL`, [userId])).rows[0] as Row | undefined
  if (!u) fail(404, 'NOT_FOUND', 'No such app account')
  const roles = parseRoles(u!.roles)
  if (restricted && !featuresOfRoles(roles).includes(f)) fail(400, 'VALIDATION', 'This person does not have that feature, so there is nothing to restrict')
  const was = ((await db.query(`SELECT 1 FROM app_user_feature_overrides WHERE user_id = ? AND feature = ? AND enabled = 0`, [userId, f])).rows).length > 0
  if (was === restricted) return { user_id: userId, feature: f, restricted, changed: false }
  if (restricted) await db.query(`INSERT INTO app_user_feature_overrides (user_id, feature, enabled, updated_by) VALUES (?,?,0,?) ON DUPLICATE KEY UPDATE enabled = 0, updated_by = VALUES(updated_by)`, [userId, f, by])
  else await db.query(`DELETE FROM app_user_feature_overrides WHERE user_id = ? AND feature = ?`, [userId, f])
  await audit(db, by, restricted ? 'APP_FEATURE_USER_RESTRICTED' : 'APP_FEATURE_USER_RESTORED', `${userId}:${f}`, { restricted: was }, { restricted })
  return { user_id: userId, feature: f, restricted, changed: true }
}

/** One person's view for the override dialog: each feature they have, whether their role or they themselves are switched off. */
export async function userFeatureView(db: Db, userId: string) {
  const u = (await db.query(`SELECT id, roles, name FROM app_users WHERE id = ? AND deleted_at IS NULL`, [userId])).rows[0] as Row | undefined
  if (!u) fail(404, 'NOT_FOUND', 'No such app account')
  const roles = parseRoles(u!.roles)
  const r = await loadRestrictions(db, userId)
  return {
    user_id: userId, name: String(u!.name ?? ''), roles,
    features: featuresOfRoles(roles).map(f => ({ feature: f, group: groupOf(f), role_off: r.role.has(f), person_off: r.user.has(f), effective: !r.role.has(f) && !r.user.has(f) })),
    all: ALL_FEATURES.length,
  }
}
