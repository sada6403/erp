import { NextRequest } from 'next/server'
import { only, readJson, reqStr } from '@/lib/app/http'
import { walletRoute } from '@/lib/walletRoute'
import { releaseWalletHold } from '@/lib/walletSync'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Give back wallet money reserved for a sale that was not completed.
export async function POST(request: NextRequest) {
  return walletRoute(request, async client => {
    const body = await readJson(request)
    only(body, ['transaction_id'])
    await releaseWalletHold(client, reqStr(body.transaction_id, 'transaction_id', 1, 36))
    return { released: true }
  })
}
