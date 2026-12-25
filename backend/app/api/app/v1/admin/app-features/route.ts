import { adminRoute } from '@/lib/sms/adminRoute'
import { fail, reqStr } from '@/lib/app/http'
import { assertUserInBranch, scopeBranchOf } from '@/lib/app/staffImportLib'
import { featureGrid, userFeatureView } from '@/lib/app/featureLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// The feature catalogue with what is switched off per role, and every per-person restriction. `?user_id=` gives one person's view.
export const GET = adminRoute(async ({ company, req }) => {
  const uid = req.nextUrl.searchParams.get('user_id')
  if (uid) {
    const id = reqStr(uid, 'user_id', 1, 191)
    await assertUserInBranch(company, scopeBranchOf(req.nextUrl.searchParams.get('scope_branch_id')), id)
    return userFeatureView(company.tp, id)
  }
  // the whole grid and the role switches are company-wide: a branch-scoped admin only gets their own people
  if (req.nextUrl.searchParams.get('scope_branch_id')) fail(403, 'FORBIDDEN', 'Only the company admin can see the role grid')
  return featureGrid(company.tp)
})
