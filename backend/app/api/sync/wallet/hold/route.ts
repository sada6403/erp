import { NextRequest } from 'next/server'
import { only, readJson, reqNum, reqStr } from '@/lib/app/http'
import { walletRoute } from '@/lib/walletRoute'
import { holdWalletAmount } from '@/lib/walletSync'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Reserve wallet money for a sale on a till set to require internet for wallet payments.
export async function POST(request: NextRequest) {
  return walletRoute(request, async client => {
    const body = await readJson(request)
    only(body, ['transaction_id', 'customer_id', 'amount'])
    return holdWalletAmount(client, {
      transactionId: reqStr(body.transaction_id, 'transaction_id', 1, 36),
      customerId: reqStr(body.customer_id, 'customer_id', 1, 36),
      amount: reqNum(body.amount, 'amount', 0.01, 100_000_000),
      deviceId: request.headers.get('x-device-id'),
    })
  })
}
