// P6c: what a POS user may do with the mobile-app users. Super Admin is global. A role with app_users_manage / app_features_manage
// works on ONE branch: the caller's own. Pure, so the rules are tested without Electron; the IPC handlers apply it to every call and the
// cloud checks the branch again (it answers 404 for anyone outside it).
export interface AppScope { global: boolean; branchId: string | null; users: boolean; features: boolean; reports: boolean }
type Perms = Record<string, unknown>

export function appScopeFor(perms: Perms | null | undefined, branchId: string | null | undefined): AppScope | null {
  const p = perms || {}
  if (p.all) return { global: true, branchId: null, users: true, features: true, reports: true }
  const users = Boolean(p.app_users_manage), features = Boolean(p.app_features_manage), reports = Boolean(p.staff_reports)
  if (!users && !features && !reports) return null
  if (!branchId) return null // a branch-scoped admin without a branch gets nothing rather than everything
  return { global: false, branchId: String(branchId), users, features, reports }
}

export type Ability = 'users' | 'features' | 'reports' | 'global'
export function can(scope: AppScope | null, a: Ability): boolean {
  if (!scope) return false
  if (a === 'global') return scope.global
  return scope.global || scope[a]
}
/** The branch id to send to the cloud as `scope_branch_id` (null for the Super Admin). */
export const scopeParam = (s: AppScope): string | null => (s.global ? null : s.branchId)
export const inScope = (s: AppScope, rowBranchId: string | null | undefined): boolean => s.global || (Boolean(rowBranchId) && rowBranchId === s.branchId)
/** Pay, bank, salary and target of a person: Super Admin only (a branch admin neither sees nor changes them). */
export const canManagePay = (s: AppScope | null): boolean => Boolean(s?.global)
