import { adminRoute } from '@/lib/sms/adminRoute'
import { customerRegistrations } from '@/lib/app/regAdminLib'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS desktop (x-api-key): how the agents registered this customer, with EVERYTHING they entered (NIC number, address, notes, the scheme, who and when;
// the NIC photos are fetched separately). Agents never get this; it is the POS admin customer view.
export const GET = adminRoute(async ({ company, params }) => customerRegistrations(company, String(params.id ?? '')))
