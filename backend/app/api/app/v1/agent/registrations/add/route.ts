import { NextResponse } from 'next/server'
import { appRoute, need } from '@/lib/app/context'
import { registerMember } from '@/lib/app/memberRegLib'
import { deletePrivateImage, readMultipart, savePrivateImage } from '@/lib/app/privateFiles'
import { fail } from '@/lib/app/http'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// v1.2 "Add member": the agent adds a Smart Buy customer directly (no admin / branch approval) and takes NO money here. Multipart: the text fields
// (address is mandatory) and two OPTIONAL NIC photos (nic_front, nic_back). The first payment is a separate later call (members/[id]/first-payment).
export const POST = appRoute({ auth: 'user', roles: ['agent'], feature: 'add_member', limiter: 'order' }, async (c) => {
  const { company, user, req } = need(c)
  const { fields, files } = await readMultipart(req)
  const body: Record<string, unknown> = { ...fields }
  if (typeof body.confirm_existing_account === 'string') body.confirm_existing_account = body.confirm_existing_account === 'true'
  // photos are validated and stored first so a bad image is a clean 400 before anything is created
  const refs: string[] = []
  try {
    const front = files.nic_front ? await savePrivateImage(files.nic_front, 'nic_front') : null
    if (front) refs.push(front)
    const back = files.nic_back ? await savePrivateImage(files.nic_back, 'nic_back') : null
    if (back) refs.push(back)
    const res = await registerMember(company, user, body, true)
    if (res.created && refs.length) {
      await company.tp.query(`UPDATE ${res.member_id ? 'smartbuy_registrations' : 'agent_added_customers'} SET nic_front_ref = ?, nic_back_ref = ? WHERE id = ?`, [front, back, res.id])
    } else {
      for (const r of refs) await deletePrivateImage(r) // a replay or no photos: nothing to keep
    }
    return NextResponse.json(res, { status: res.created ? 201 : 200, headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    for (const r of refs) await deletePrivateImage(r)
    if (e instanceof Error && !(e as { status?: number }).status && /sharp|image/i.test(e.message)) fail(400, 'VALIDATION', 'The photo could not be read')
    throw e
  }
})
