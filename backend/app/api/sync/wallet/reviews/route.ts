import { NextRequest } from 'next/server'
import { walletRoute } from '@/lib/walletRoute'
import { listWalletReviews } from '@/lib/walletSync'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Refused wallet payments waiting for an admin decision (?status=all includes closed ones).
export async function GET(request: NextRequest) {
  return walletRoute(request, async client => ({
    items: await listWalletReviews(client, request.nextUrl.searchParams.get('status') === 'all' ? 'all' : 'open'),
  }))
}
