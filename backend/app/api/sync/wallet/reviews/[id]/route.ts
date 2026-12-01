import { NextRequest } from 'next/server'
import { oneOf, only, optStr, readJson, reqStr } from '@/lib/app/http'
import { walletRoute } from '@/lib/walletRoute'
import { COLLECTION_METHODS, resolveWalletReview } from '@/lib/walletSync'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Close a refused wallet payment: the money was collected from the customer, or it is written off. A reason is required.
export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  return walletRoute(request, async client => {
    const { id } = await ctx.params
    const body = await readJson(request)
    only(body, ['action', 'reason', 'method', 'reference', 'resolved_by'])
    const action = oneOf(body.action, 'action', ['collected', 'written_off'] as const)
    return {
      item: await resolveWalletReview(client, id, {
        action,
        reason: reqStr(body.reason, 'reason', 3, 300),
        method: action === 'collected' ? oneOf(body.method, 'method', COLLECTION_METHODS) : null,
        reference: optStr(body.reference, 'reference', 100),
        resolvedBy: optStr(body.resolved_by, 'resolved_by', 36),
      }),
    }
  })
}
