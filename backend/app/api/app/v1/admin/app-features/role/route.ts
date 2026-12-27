import { adminRoute } from '@/lib/sms/adminRoute'
import { fail, only, optStr } from '@/lib/app/http'
import { featureGrid, setRoleFeature } from '@/lib/app/featureLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Switch a feature off for a whole role, or back to its default (on). It can only restrict: a role never gets a feature it does not have.
export const PUT = adminRoute(async ({ company, body }) => {
  const b = await body()
  only(b, ['role', 'feature', 'enabled', 'updated_by', 'scope_branch_id'])
  // a role switch changes every branch, so a branch-scoped admin can never make it
  if (b.scope_branch_id) fail(403, 'FORBIDDEN', 'Role switches are for the company admin only')
  if (typeof b.enabled !== 'boolean') fail(400, 'VALIDATION', 'enabled must be true or false')
  const r = await setRoleFeature(company.tp, b.role, b.feature, b.enabled, optStr(b.updated_by, 'updated_by', 100))
  return { ...r, grid: await featureGrid(company.tp) }
})
