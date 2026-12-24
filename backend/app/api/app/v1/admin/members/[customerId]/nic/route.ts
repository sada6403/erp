import { NextRequest, NextResponse } from 'next/server'
import { resolveAdminCompany } from '@/lib/app/adminLib'
import { fail, handleError, only, readJson, reqStr } from '@/lib/app/http'
import { canonicalNic, nicOnFile, storeCounterNic } from '@/lib/app/nicVerify'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POS admin (sync key). A Smart Buy member added at the counter has no join request, so no NIC hash for agent ordering
// ("Buy for customer"). Here an admin types the NIC once; only its keyed hash is kept, never the number.
async function load(req: NextRequest, customerId: string) {
  const company = await resolveAdminCompany(req)
  const c = await company.tp.query(`SELECT id FROM customers WHERE id = ?`, [customerId])
  if (!c.rows.length) fail(404, 'NOT_FOUND', 'Customer not found')
  const m = await company.tp.query(`SELECT id FROM chit_members WHERE customer_id = ?`, [customerId])
  if (!m.rows.length) fail(404, 'NOT_FOUND', 'This customer is not a Smart Buy member')
  return { company, memberIds: m.rows.map(r => String((r as { id: unknown }).id)) }
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ customerId: string }> }) {
  try {
    const { customerId } = await ctx.params
    const { company, memberIds } = await load(req, customerId)
    const s = await nicOnFile(company.tp, memberIds, customerId)
    return NextResponse.json({ on_file: s.onFile, entered_by_admin: s.byAdmin }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    return handleError(err)
  }
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ customerId: string }> }) {
  try {
    const { customerId } = await ctx.params
    const { company, memberIds } = await load(req, customerId)
    const b = await readJson(req)
    only(b, ['nic', 'entered_by'])
    const nic = reqStr(b.nic, 'nic', 9, 20)
    if (!canonicalNic(nic)) fail(400, 'VALIDATION', 'Enter a valid NIC: 9 digits and V or X, or 12 digits')
    // Only fills a gap, or corrects an earlier admin entry. A NIC that came from the member's own join request is not overwritten.
    const s = await nicOnFile(company.tp, memberIds, customerId)
    if (s.onFile && !s.byAdmin) fail(409, 'CONFLICT', 'A NIC is already on file for this member')
    await storeCounterNic(company.tp, customerId, nic)
    // The audit row carries who and when, never the NIC.
    await company.tp.query(`INSERT INTO audit_logs (id, user_id, action, table_name, record_id, old_values, new_values) VALUES (UUID(),?,?,?,?,?,?)`,
      [null, 'SMARTBUY_NIC_ENTERED', 'smartbuy_nic_verifiers', customerId, null, JSON.stringify({ entered_by: String(b.entered_by ?? '').slice(0, 100) || null, replaced: s.byAdmin })])
      .catch(() => undefined)
    return NextResponse.json({ on_file: true, entered_by_admin: true })
  } catch (err) {
    return handleError(err)
  }
}
