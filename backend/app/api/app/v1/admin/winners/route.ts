import { adminRoute } from '@/lib/sms/adminRoute'
import { adminWinnerList } from '@/lib/app/winnersLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS desktop (company key): every draw winner with its announcement / award state. Optional ?scheme_id=.
export const GET = adminRoute(async ({ company, req }) => adminWinnerList(company, req.nextUrl.searchParams.get('scheme_id')))
