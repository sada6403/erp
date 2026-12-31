// M7: an agent registers a Smart Buy customer in the field and collects the scheme's FIRST-period contribution in cash
// (contribution_amount of the chosen scheme: one month of a monthly plan, one week of a weekly plan). There is no separate membership fee.
//
// One request does everything or nothing. The agent's tick "payment collected" is a server rule, not a button state: without it nothing is
// created (no customer, member, login, row or SMS). On success, in ONE transaction: the customer (or the POS customer with the same
// mobile), the Smart Buy member, the app login (user id + temporary password, forced change) and the registration row (fee, collecting
// agent, receipt number, meeting notes) and the member's first contribution (cycle 1, collected by the agent). The tick is the confirmation and the
// cash is the agent's responsibility, so that first contribution is posted APPROVED straight away (no branch verification); later cycles are not. After the commit two texts are queued through the SMS service: the login, then the contribution receipt.
import { randomUUID } from 'crypto'
import type { AppCompany, AppUserCtx } from './context'
import { fail, only, optStr, reqStr, round2, toIso } from './http'
import { getModules } from './settings'
import { generateTempPassword, hashPassword, maskPhone, normalizePhone } from './security'
import { canonicalNic, nicHmac } from './nicVerify'
import { capacityOf, registrationError } from './joinLib'
import { writeAudit } from './staffLib'
import { sendSms } from '../sms/smsService'
import type { ReportRange, ReportScope } from './staffReportLib'

type Row = Record<string, unknown>
export const ADD_MEMBER_FIELDS = ['client_event_id', 'scheme_id', 'full_name', 'phone', 'nic_number', 'address', 'notes', 'confirm_existing_account']
export const FIRST_PAYMENT_FIELDS = ['client_event_id', 'fee_amount']
export const REGISTRATION_FIELDS = ['client_event_id', 'scheme_id', 'full_name', 'phone', 'nic_number', 'address', 'notes', 'payment_collected', 'fee_amount', 'confirm_existing_account']
export const NOTES_MAX = 2000
const TEMP_DAYS = 7


export interface RegistrationReceiptDto {
  receipt_number: string
  issued_at: string
  company_name: string
  branch_name: string | null
  customer_name: string
  /** the user id the customer signs in with (never the password) */
  member_no: string | null
  scheme_name: string
  /** the first-period contribution of the scheme (Rs) */
  fee_amount: number
  /** which cycle this payment is for (always 1 at registration) and how often the scheme collects */
  cycle_no: number
  frequency: string
  agent_name: string
  agent_code: string
  /** the fee was collected in cash by this agent */
  collected_by: string
}
export interface RegistrationResultDto {
  id: string
  created: boolean
  /** '' when the customer was added without a Smart Buy scheme */
  member_id: string
  customer_name?: string
  customer_id: string
  member_no: string | null
  /** a new login was made (false when the mobile already had an app account: its password is left alone) */
  login_created: boolean
  /** what the SMS service did with each text: queued, or why not (gateway_off, event_off, suppressed, ...) */
  invite_sms: string
  receipt_sms: string
  /** one-time login for the WhatsApp fallback; only when the login text was NOT queued (see contracts/memberRegistration.ts) */
  login_fallback?: { user_id: string; temp_password: string } | null
  /** false for "Add member" (the first payment is taken later with collectFirstPayment) */
  payment_collected?: boolean
  /** null when the customer was added without a Smart Buy scheme */
  receipt: RegistrationReceiptDto | null
}

const dupe = (e: unknown) => /ER_DUP_ENTRY|Duplicate entry/i.test(String((e as Error)?.message ?? e))
const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

async function receiptOf(company: AppCompany, id: string): Promise<{ dto: RegistrationReceiptDto; row: Row } | null> {
  const r = (await company.tp.query<Row>(
    `SELECT g.*, s.name AS scheme_name, s.frequency AS frequency, b.name AS branch_name, a.name AS agent_name, a.code AS agent_code, u.member_no
       FROM smartbuy_registrations g LEFT JOIN chit_schemes s ON s.id = g.scheme_id LEFT JOIN branches b ON b.id = g.branch_id
       LEFT JOIN agents a ON a.id = COALESCE(g.collected_by_agent_id, g.agent_id) LEFT JOIN app_users u ON u.id = g.app_user_id WHERE g.id = ? LIMIT 1`, [id])).rows[0]
  if (!r) return null
  return {
    row: r,
    dto: {
      receipt_number: String(r.receipt_number), issued_at: toIso(r.collected_at ?? r.created_at) ?? '', company_name: company.name,
      branch_name: r.branch_name ? String(r.branch_name) : null, customer_name: String(r.full_name), member_no: r.member_no ? String(r.member_no) : null,
      scheme_name: String(r.scheme_name ?? ''), fee_amount: round2(Number(r.fee_amount) || 0), cycle_no: Number(r.cycle_no) || 1, frequency: String(r.frequency ?? 'monthly'),
      agent_name: String(r.agent_name ?? ''), agent_code: String(r.agent_code ?? ''), collected_by: String(r.agent_name ?? ''),
    },
  }
}

async function nextReceiptNumber(company: AppCompany): Promise<string> {
  const n = Number((await company.tp.query<Row>(`SELECT COUNT(*) n FROM smartbuy_registrations`)).rows[0]?.n) || 0
  return `MF-${String(n + 1).padStart(5, '0')}`
}

/** Who may see a registration: the agent themself (the receipt can be printed again); managers and admins use the scoped list below. */
export async function ownReceipt(company: AppCompany, user: AppUserCtx, id: string): Promise<RegistrationReceiptDto> {
  const r = await receiptOf(company, id)
  if (!r || !user.agentId || String(r.row.agent_id) !== user.agentId) fail(404, 'NOT_FOUND', 'Registration not found')
  return r.dto
}
export async function ownRegistrations(company: AppCompany, user: AppUserCtx, limit = 30): Promise<Array<{ id: string; created_at: string | null; full_name: string; scheme_name: string; fee_amount: number; receipt_number: string; member_no: string | null }>> {
  if (!user.agentId) fail(403, 'FORBIDDEN', 'Not allowed for this account')
  const { rows } = await company.tp.query<Row>(
    `SELECT g.id, g.created_at, g.full_name, g.fee_amount, g.receipt_number, s.name AS scheme_name, u.member_no FROM smartbuy_registrations g
       LEFT JOIN chit_schemes s ON s.id = g.scheme_id LEFT JOIN app_users u ON u.id = g.app_user_id WHERE g.agent_id = ? ORDER BY g.created_at DESC LIMIT ${Math.min(Math.max(limit, 1), 100)}`, [user.agentId])
  return rows.map(r => ({ id: String(r.id), created_at: toIso(r.created_at), full_name: String(r.full_name), scheme_name: String(r.scheme_name ?? ''), fee_amount: round2(Number(r.fee_amount) || 0), receipt_number: String(r.receipt_number), member_no: r.member_no ? String(r.member_no) : null }))
}

/** The checked fields of a registration request (shared by the check step and the real registration). Throws 400 VALIDATION on a bad field. */
function parseRegistration(f: Record<string, unknown>, addOnly = false) {
  only(f, addOnly ? ADD_MEMBER_FIELDS : REGISTRATION_FIELDS)
  const eventId = reqStr(f.client_event_id, 'client_event_id', 8, 64)
  // "Add member" works without a scheme (a company with no open Smart Buy scheme still adds customers); the older flow always needs one
  const schemeId = addOnly && (f.scheme_id == null || f.scheme_id === '') ? '' : reqStr(f.scheme_id, 'scheme_id', 1, 191)
  const fullName = reqStr(f.full_name, 'full_name', 2, 255)
  const phone = normalizePhone(reqStr(f.phone, 'phone', 7, 20))
  if (!phone) fail(400, 'VALIDATION', 'Enter a valid mobile number (07XXXXXXXX)')
  const nicRaw = f.nic_number == null || f.nic_number === '' ? null : reqStr(f.nic_number, 'nic_number', 10, 12)
  const nicCanon = nicRaw ? canonicalNic(nicRaw) : null
  if (nicRaw && !nicCanon) fail(400, 'VALIDATION', 'Enter a valid NIC number')
  // "Add member" (no payment): the address is mandatory. The older register-and-collect flow keeps it optional.
  const address = addOnly ? reqStr(f.address, 'address', 5, 512) : optStr(f.address, 'address', 512)
  const notes = optStr(f.notes, 'notes', NOTES_MAX)
  if (f.payment_collected !== undefined && typeof f.payment_collected !== 'boolean') fail(400, 'VALIDATION', 'payment_collected must be true or false')
  if (f.confirm_existing_account !== undefined && typeof f.confirm_existing_account !== 'boolean') fail(400, 'VALIDATION', 'confirm_existing_account must be true or false')
  const confirmExisting = f.confirm_existing_account === true
  if (f.fee_amount !== undefined && (typeof f.fee_amount !== 'number' || !Number.isFinite(f.fee_amount))) fail(400, 'VALIDATION', 'fee_amount must be a number')

  return { eventId, schemeId, fullName, phone, nicRaw, nicCanon, address, notes, confirmExisting }
}

/**
 * v1.2: `addOnly` is the agent's plain "Add member": the customer, Smart Buy member and app login are created at once (no admin or branch approval) and NO
 * money is taken. Address is mandatory. The first payment is a separate, later action (`collectFirstPayment`). The login text goes out as before.
 */
export async function registerMember(company: AppCompany, user: AppUserCtx, f: Record<string, unknown>, addOnly = false): Promise<RegistrationResultDto> {
  if (!user.agentId) fail(403, 'FORBIDDEN', 'Not allowed for this account')
  if (!(await getModules(company)).smartbuy) fail(403, 'MODULE_DISABLED', 'Smart Buy is not available.')
  const agentId = user.agentId
  const { eventId, schemeId, fullName, phone, nicCanon, address, notes, confirmExisting } = parseRegistration(f, addOnly)

  if (addOnly && !schemeId) return addCustomerOnly(company, user, { eventId, fullName, phone, nicCanon, address: address as string, confirmExisting })

  // a retry of the same registration returns the same result and sends nothing again
  const prior = (await company.tp.query<Row>(`SELECT id FROM smartbuy_registrations WHERE agent_id = ? AND client_event_id = ? LIMIT 1`, [agentId, eventId])).rows[0]
  if (prior) return replay(company, String(prior.id))

  // the amount comes from the scheme (never from the client): its first-period contribution
  const pre = (await company.tp.query<Row>(`SELECT contribution_amount FROM chit_schemes WHERE id = ? LIMIT 1`, [schemeId])).rows[0]
  if (!pre) fail(404, 'NOT_FOUND', 'This scheme is not open for joining.')
  const fee = round2(Number(pre.contribution_amount) || 0)
  // THE GATE: nothing below runs unless the agent confirms the cash was collected (when there is something to collect)
  if (!addOnly && fee > 0 && f.payment_collected !== true) fail(400, 'PAYMENT_NOT_COLLECTED', 'Tick "payment collected" after you receive the first contribution. The registration is not complete until then.')
  if (!addOnly && fee > 0 && round2(Number(f.fee_amount)) !== fee) fail(409, 'FEE_CHANGED', `The first contribution of this scheme is Rs ${money(fee)}. Check the amount and try again.`)

  const nicKey = nicCanon ? nicHmac(nicCanon) : null
  if (nicKey) {
    const d = await company.tp.query(`SELECT 1 FROM smartbuy_registrations WHERE nic_hmac = ? LIMIT 1`, [nicKey])
    if (d.rows[0]) fail(409, 'ALREADY_MEMBER', 'This NIC was already registered.')
  }
  const agent = (await company.tp.query<Row>(`SELECT id, name, code, branch_id FROM agents WHERE id = ? AND COALESCE(status,'active') = 'active' LIMIT 1`, [agentId])).rows[0]
  if (!agent) fail(403, 'FORBIDDEN', 'Not allowed for this account')
  const branchId = agent.branch_id ? String(agent.branch_id) : null

  const temp = generateTempPassword()
  const hash = await hashPassword(temp)
  const conn = await company.tp.connect()
  let regId = '', memberId = '', customerId = '', userId: string | null = null, memberNo: string | null = null, loginCreated = false, schemeName = ''
  try {
    await conn.query('START TRANSACTION')
    const sch = (await conn.query<Row>(`SELECT * FROM chit_schemes WHERE id = ? FOR UPDATE`, [schemeId])).rows[0]
    if (!sch || !['active', 'pending'].includes(String(sch.status))) { await conn.query('ROLLBACK'); fail(404, 'NOT_FOUND', 'This scheme is not open for joining.') }
    schemeName = String(sch.name ?? '')
    if (!addOnly && round2(Number(sch.contribution_amount) || 0) !== fee) { await conn.query('ROLLBACK'); fail(409, 'FEE_CHANGED', 'The scheme amount just changed. Check the amount and try again.') }
    const closed = registrationError(sch)
    if (closed) { await conn.query('ROLLBACK'); fail(409, 'CONFLICT', closed) }
    const cnt = (await conn.query<Row>(`SELECT COUNT(*) n, COALESCE(MAX(join_order),0) m FROM chit_members WHERE scheme_id = ? AND status <> 'withdrawn'`, [schemeId])).rows[0]
    if (Number(cnt.n) >= capacityOf(sch)) { await conn.query('ROLLBACK'); fail(409, 'SCHEME_FULL', 'This scheme is full.') }
    const maxOrder = Number((await conn.query<Row>(`SELECT COALESCE(MAX(join_order),0) m FROM chit_members WHERE scheme_id = ?`, [schemeId])).rows[0].m)

    const ex = (await conn.query<Row>(`SELECT id FROM customers WHERE phone = ? ORDER BY created_at LIMIT 1`, [phone])).rows[0]
    customerId = ex ? String(ex.id) : randomUUID()
    if (!ex) await conn.query(`INSERT INTO customers (id, name, phone, address) VALUES (?, ?, ?, ?)`, [customerId, fullName, phone, address])
    if ((await conn.query(`SELECT 1 FROM chit_members WHERE scheme_id = ? AND customer_id = ? AND status <> 'withdrawn' LIMIT 1`, [schemeId, customerId])).rows[0]) {
      await conn.query('ROLLBACK'); fail(409, 'ALREADY_MEMBER', 'This person is already a member of the scheme.')
    }
    memberId = randomUUID()
    const order = maxOrder + 1
    await conn.query(
      `INSERT INTO chit_members (id, scheme_id, customer_id, agent_id, join_order, is_early_redemption, contributions_paid, status, enrolled_branch_id) VALUES (?, ?, ?, ?, ?, ?, 0, 'active', ?)`,
      [memberId, schemeId, customerId, agentId, order, order <= Number(sch.early_redemption_count ?? 0) ? 1 : 0, branchId])
    if (String(sch.status) === 'pending' && Number(cnt.n) + 1 >= Number(sch.min_members ?? 1)) await conn.query(`UPDATE chit_schemes SET status = 'active' WHERE id = ?`, [schemeId])

    // the app login. A mobile that already has an app account keeps its password: it only gains the Smart Buy role.
    const own = (await conn.query<Row>(`SELECT id, roles, member_no, customer_id FROM app_users WHERE phone = ? AND deleted_at IS NULL LIMIT 1`, [phone])).rows[0]
    if (own) {
      // A number that already has an app account is never changed silently: the agent must confirm first (after the member / scheme checks above, so an
      // "already a member" or "scheme full" answer wins). The refusal rolls everything back and says only that an account exists, never whose it is.
      if (!confirmExisting) { await conn.query('ROLLBACK'); fail(409, 'ACCOUNT_EXISTS', 'This number already has an account. Confirm to add Smart Buy to it.') }
      userId = String(own.id); memberNo = own.member_no ? String(own.member_no) : null
      let roles: string[] = []
      try { roles = JSON.parse(String(own.roles || '[]')) } catch { roles = [] }
      const merged = Array.from(new Set([...roles, 'customer', 'smartbuy']))
      await conn.query(`UPDATE app_users SET roles = ?, customer_id = COALESCE(customer_id, ?) WHERE id = ?`, [JSON.stringify(merged), customerId, userId])
    } else {
      userId = randomUUID(); loginCreated = true
      let seq = Number((await conn.query<Row>(`SELECT COUNT(*) n FROM app_users WHERE member_no LIKE 'NP-%'`)).rows[0]?.n || 0) + 1
      for (;;) {
        const cand = `NP-${seq}`
        if (!(await conn.query(`SELECT 1 FROM app_users WHERE member_no = ? LIMIT 1`, [cand])).rows[0]) { memberNo = cand; break }
        seq++
      }
      await conn.query(
        `INSERT INTO app_users (id, phone, member_no, name, password_hash, must_change_password, temp_password_expires_at, customer_id, roles, status, created_by_source)
         VALUES (?, ?, ?, ?, ?, 1, DATE_ADD(NOW(), INTERVAL ${TEMP_DAYS} DAY), ?, ?, 'active', 'agent_registration')`,
        [userId, phone, memberNo, fullName, hash, customerId, JSON.stringify(['customer', 'smartbuy'])])
    }

    regId = randomUUID()
    const receipt = await nextReceiptNumber(company)
    await conn.query(
      `INSERT INTO smartbuy_registrations (id, client_event_id, agent_id, branch_id, customer_id, member_id, scheme_id, app_user_id, full_name, phone, nic_hmac, notes,
         fee_amount, payment_collected, collected_by_agent_id, collected_at, receipt_number, login_created, cycle_no, contribution_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${addOnly ? 'NULL' : 'NOW()'},?,?,?,?)`,
      [regId, eventId, agentId, branchId, customerId, memberId, schemeId, userId, fullName, phone, nicKey, notes, fee, !addOnly && fee > 0 ? 1 : 0, !addOnly && fee > 0 ? agentId : null, receipt, loginCreated ? 1 : 0, 1, !addOnly && fee > 0 ? regId : null])
    if (!addOnly && fee > 0) {
      // the first contribution (cycle 1): a cash collection by the agent that is CONFIRMED at once (registration already requires the payment tick),
      // exactly what the POS does on approval: status approved + the member's contributions_paid. It stays on the agent's collected list (read-only
      // for the branch). Its id is the registration id (one payment per registration, replay-safe).
      await conn.query(
        `INSERT INTO chit_contributions (id, scheme_id, member_id, cycle_no, contribution_type, amount, method, receipt_number, status, collected_by_agent_id,
            branch_id, commission_amount, credit_applied, late_fee_applied, notes, paid_at, verified_at)
         VALUES (?,?,?,1,'cycle',?,'cash',?,'approved',?,?,0,0,0,'First contribution collected at registration',NOW(),NOW())`,
        [regId, schemeId, memberId, fee, receipt, agentId, branchId])
      await conn.query(`UPDATE chit_members SET contributions_paid = contributions_paid + ? WHERE id = ?`, [fee, memberId])
      await conn.query(`INSERT INTO app_collections (contribution_id, agent_id, member_id, receipt_number, receipt_seq) VALUES (?,?,?,?,NULL)`, [regId, agentId, memberId, receipt])
    }
    await conn.query('COMMIT')
  } catch (e) {
    try { await conn.query('ROLLBACK') } catch { /* already rolled back */ }
    if (dupe(e)) { // two taps / a retry racing the first request
      const again = (await company.tp.query<Row>(`SELECT id FROM smartbuy_registrations WHERE agent_id = ? AND client_event_id = ? LIMIT 1`, [agentId, eventId])).rows[0]
      if (again) return replay(company, String(again.id))
      fail(409, 'CONFLICT', 'Could not finish this registration. Try again.')
    }
    throw e
  } finally {
    conn.release()
  }

  await writeAudit(company, user.userId, 'smartbuy_member_registered', 'smartbuy_registrations', regId, null,
    { agent_id: agentId, scheme_id: schemeId, fee_amount: fee, add_only: addOnly, login_created: loginCreated, attached_existing_account: !loginCreated }).catch(() => undefined) // never the phone, NIC or password

  // two texts, in this order; each is keyed by the registration so a retry never sends them again
  const invite = loginCreated && memberNo
    ? await sendSms(company.tp, { event: 'customer_invite', phone, vars: { id: memberNo, password: temp }, key: `reg:${regId}`, userId }).catch(() => 'error' as const)
    : 'login_exists'
  const receiptSms = addOnly ? 'not_collected' : fee > 0
    ? await sendSms(company.tp, { event: 'membership_receipt', phone, vars: { amount: money(fee), receipt: (await receiptOf(company, regId))?.dto.receipt_number ?? '', scheme: schemeName }, key: `reg:${regId}`, userId }).catch(() => 'error' as const)
    : 'no_fee'
  const r = (await receiptOf(company, regId))!
  // The SMS is the default way the customer gets their login. Only when it was not queued does the agent get the one-time credentials for the WhatsApp fallback.
  const loginFallback = loginCreated && memberNo && invite !== 'queued' && invite !== 'duplicate' ? { user_id: memberNo, temp_password: temp } : null
  return { id: regId, created: true, member_id: memberId, customer_id: customerId, member_no: memberNo, login_created: loginCreated, invite_sms: String(invite), receipt_sms: String(receiptSms), login_fallback: loginFallback, payment_collected: !addOnly && fee > 0, receipt: r.dto }
}

/**
 * "Add member" with no Smart Buy scheme: the customer and the app login are created (no approval, no money); no member / registration row exists.
 * The same attempt id returns the stored customer on a retry and sends nothing again. NIC photo refs live in `agent_added_customers`.
 */
async function addCustomerOnly(company: AppCompany, user: AppUserCtx, p: { eventId: string; fullName: string; phone: string; nicCanon: string | null; address: string; confirmExisting: boolean }): Promise<RegistrationResultDto> {
  const agentId = user.agentId as string
  const stored = async (id: string, created: boolean): Promise<RegistrationResultDto> => {
    const r = (await company.tp.query<Row>(`SELECT a.*, c.name AS customer_name, u.member_no FROM agent_added_customers a LEFT JOIN customers c ON c.id = a.customer_id LEFT JOIN app_users u ON u.id = a.app_user_id WHERE a.id = ?`, [id])).rows[0]
    return { id, created, member_id: '', customer_id: String(r.customer_id), customer_name: String(r.customer_name ?? p.fullName), member_no: r.member_no ? String(r.member_no) : null, login_created: Number(r.login_created) === 1, invite_sms: 'replay', receipt_sms: 'not_collected', payment_collected: false, receipt: null }
  }
  const prior = (await company.tp.query<Row>(`SELECT id FROM agent_added_customers WHERE agent_id = ? AND client_event_id = ? LIMIT 1`, [agentId, p.eventId])).rows[0]
  if (prior) return stored(String(prior.id), false)
  const agent = (await company.tp.query<Row>(`SELECT id, branch_id FROM agents WHERE id = ? AND COALESCE(status,'active') = 'active' LIMIT 1`, [agentId])).rows[0]
  if (!agent) fail(403, 'FORBIDDEN', 'Not allowed for this account')
  const branchId = agent.branch_id ? String(agent.branch_id) : null
  const temp = generateTempPassword(); const hash = await hashPassword(temp)
  const id = randomUUID(); let customerId = '', userId = '', memberNo: string | null = null, loginCreated = false
  const conn = await company.tp.connect()
  try {
    await conn.query('START TRANSACTION')
    const ex = (await conn.query<Row>(`SELECT id FROM customers WHERE phone = ? ORDER BY created_at LIMIT 1`, [p.phone])).rows[0]
    customerId = ex ? String(ex.id) : randomUUID()
    if (!ex) await conn.query(`INSERT INTO customers (id, name, phone, address) VALUES (?, ?, ?, ?)`, [customerId, p.fullName, p.phone, p.address])
    const own = (await conn.query<Row>(`SELECT id, roles, member_no FROM app_users WHERE phone = ? AND deleted_at IS NULL LIMIT 1`, [p.phone])).rows[0]
    if (own) {
      if (!p.confirmExisting) { await conn.query('ROLLBACK'); fail(409, 'ACCOUNT_EXISTS', 'This number already has an account. Confirm to link it to this customer.') }
      userId = String(own.id); memberNo = own.member_no ? String(own.member_no) : null
      let roles: string[] = []
      try { roles = JSON.parse(String(own.roles || '[]')) } catch { roles = [] }
      await conn.query(`UPDATE app_users SET roles = ?, customer_id = COALESCE(customer_id, ?) WHERE id = ?`, [JSON.stringify(Array.from(new Set([...roles, 'customer']))), customerId, userId])
    } else {
      userId = randomUUID(); loginCreated = true
      let seq = Number((await conn.query<Row>(`SELECT COUNT(*) n FROM app_users WHERE member_no LIKE 'NP-%'`)).rows[0]?.n || 0) + 1
      for (;;) { const cand = `NP-${seq}`; if (!(await conn.query(`SELECT 1 FROM app_users WHERE member_no = ? LIMIT 1`, [cand])).rows[0]) { memberNo = cand; break } seq++ }
      await conn.query(
        `INSERT INTO app_users (id, phone, member_no, name, password_hash, must_change_password, temp_password_expires_at, customer_id, roles, status, created_by_source)
         VALUES (?, ?, ?, ?, ?, 1, DATE_ADD(NOW(), INTERVAL ${TEMP_DAYS} DAY), ?, ?, 'active', 'agent_registration')`,
        [userId, p.phone, memberNo, p.fullName, hash, customerId, JSON.stringify(['customer'])])
    }
    await conn.query(`INSERT INTO agent_added_customers (id, client_event_id, agent_id, branch_id, customer_id, app_user_id, login_created) VALUES (?,?,?,?,?,?,?)`, [id, p.eventId, agentId, branchId, customerId, userId, loginCreated ? 1 : 0])
    await conn.query('COMMIT')
  } catch (e) {
    try { await conn.query('ROLLBACK') } catch { /* already rolled back */ }
    if (dupe(e)) { const again = (await company.tp.query<Row>(`SELECT id FROM agent_added_customers WHERE agent_id = ? AND client_event_id = ? LIMIT 1`, [agentId, p.eventId])).rows[0]; if (again) return stored(String(again.id), false) }
    throw e
  } finally { conn.release() }
  await writeAudit(company, user.userId, 'customer_added_by_agent', 'agent_added_customers', id, null, { agent_id: agentId, login_created: loginCreated }).catch(() => undefined)
  const invite = loginCreated && memberNo ? await sendSms(company.tp, { event: 'customer_invite', phone: p.phone, vars: { id: memberNo, password: temp }, key: `add:${id}`, userId }).catch(() => 'error' as const) : 'login_exists'
  const loginFallback = loginCreated && memberNo && invite !== 'queued' && invite !== 'duplicate' ? { user_id: memberNo, temp_password: temp } : null
  return { id, created: true, member_id: '', customer_id: customerId, customer_name: p.fullName, member_no: memberNo, login_created: loginCreated, invite_sms: String(invite), receipt_sms: 'not_collected', login_fallback: loginFallback, payment_collected: false, receipt: null }
}

export interface FirstPaymentResultDto {
  id: string
  created: boolean
  member_id: string
  payment_collected: true
  /** what the SMS service did with the receipt text (queued, or why not) */
  receipt_sms: string
  receipt: RegistrationReceiptDto
}

/**
 * v1.2: the first payment of a member who was added WITHOUT paying ("Add member"). A separate, later action: the agent receives the cash, this
 * posts cycle 1 as a confirmed cash collection by the agent (exactly what the one-step registration did), texts the customer the receipt
 * (event `membership_receipt`) and returns the bill the agent prints. One payment per registration: a retry or a second tap returns the same bill.
 */
export async function collectFirstPayment(company: AppCompany, user: AppUserCtx, memberId: string, f: Record<string, unknown>): Promise<FirstPaymentResultDto> {
  if (!user.agentId) fail(403, 'FORBIDDEN', 'Not allowed for this account')
  const agentId = user.agentId
  only(f, FIRST_PAYMENT_FIELDS)
  reqStr(f.client_event_id, 'client_event_id', 8, 64)
  if (typeof f.fee_amount !== 'number' || !Number.isFinite(f.fee_amount)) fail(400, 'VALIDATION', 'fee_amount must be a number')
  const reg = (await company.tp.query<Row>(
    `SELECT g.* FROM smartbuy_registrations g JOIN chit_members m ON m.id = g.member_id WHERE g.member_id = ? AND m.agent_id = ? LIMIT 1`, [memberId, agentId])).rows[0]
  if (!reg) fail(404, 'NOT_FOUND', 'No first payment is waiting for this member.')
  const regId = String(reg.id)
  const done = async (created: boolean, receiptSms: string): Promise<FirstPaymentResultDto> => {
    const r = (await receiptOf(company, regId))!
    return { id: regId, created, member_id: memberId, payment_collected: true, receipt_sms: receiptSms, receipt: r.dto }
  }
  if (Number(reg.payment_collected) === 1) return done(false, 'replay')
  const sch = (await company.tp.query<Row>(`SELECT * FROM chit_schemes WHERE id = ? LIMIT 1`, [String(reg.scheme_id)])).rows[0]
  if (!sch) fail(404, 'NOT_FOUND', 'Scheme not found')
  if (!['active', 'pending'].includes(String(sch.status))) fail(409, 'CONFLICT', `Cannot collect on a ${String(sch.status)} scheme`)
  const fee = round2(Number(sch.contribution_amount) || 0)
  if (fee <= 0) fail(409, 'CONFLICT', 'This scheme has no first payment to collect.')
  if (round2(Number(f.fee_amount)) !== fee) fail(409, 'FEE_CHANGED', `The first contribution of this scheme is Rs ${money(fee)}. Check the amount and try again.`)
  const conn = await company.tp.connect()
  try {
    await conn.query('START TRANSACTION')
    const upd = await conn.query(
      `UPDATE smartbuy_registrations SET payment_collected = 1, fee_amount = ?, collected_by_agent_id = ?, collected_at = NOW(), contribution_id = id WHERE id = ? AND payment_collected = 0`, [fee, agentId, regId])
    if (Number((upd.rows as unknown as { affectedRows?: number }).affectedRows ?? 0) < 1) { await conn.query('ROLLBACK'); return done(false, 'replay') }
    await conn.query(
      `INSERT INTO chit_contributions (id, scheme_id, member_id, cycle_no, contribution_type, amount, method, receipt_number, status, collected_by_agent_id,
          branch_id, commission_amount, credit_applied, late_fee_applied, notes, paid_at, verified_at)
       VALUES (?,?,?,?,'cycle',?,'cash',?,'approved',?,?,0,0,0,'First contribution collected (first payment bill)',NOW(),NOW())`,
      [regId, String(reg.scheme_id), memberId, Number(reg.cycle_no) || 1, fee, String(reg.receipt_number), agentId, reg.branch_id ? String(reg.branch_id) : null])
    await conn.query(`UPDATE chit_members SET contributions_paid = contributions_paid + ? WHERE id = ?`, [fee, memberId])
    await conn.query(`INSERT INTO app_collections (contribution_id, agent_id, member_id, receipt_number, receipt_seq) VALUES (?,?,?,?,NULL)`, [regId, agentId, memberId, String(reg.receipt_number)])
    await conn.query('COMMIT')
  } catch (e) {
    try { await conn.query('ROLLBACK') } catch { /* already rolled back */ }
    if (dupe(e)) return done(false, 'replay')
    throw e
  } finally {
    conn.release()
  }
  await writeAudit(company, user.userId, 'smartbuy_first_payment_collected', 'smartbuy_registrations', regId, null, { agent_id: agentId, scheme_id: String(reg.scheme_id), fee_amount: fee }).catch(() => undefined)
  const sms = await sendSms(company.tp, { event: 'membership_receipt', phone: String(reg.phone), vars: { amount: money(fee), receipt: String(reg.receipt_number), scheme: String(sch.name ?? '') }, key: `reg:${regId}`, userId: reg.app_user_id ? String(reg.app_user_id) : undefined })
    .catch(() => 'error' as const)
  return done(true, String(sms))
}

export interface RegistrationBillPreviewDto {
  /** nothing was created: this is the bill the agent will complete */
  preview: true
  scheme_id: string
  scheme_name: string
  frequency: string
  cycle_no: number
  /** the scheme's first-period contribution (Rs) */
  amount: number
  customer_name: string
  phone: string
  company_name: string
  branch_name: string | null
  agent_name: string
  agent_code: string
  /** this attempt was already completed (a retry): the bill is already issued */
  already_completed: boolean
}

/**
 * Step 1 of M7: the agent has filled the form and tapped Confirm. Everything the registration checks is checked here (fields, scheme open and not full,
 * fee unchanged, NIC and member duplicates, "this number already has an account" confirmation) but NOTHING is written: no customer, member, login, row
 * or SMS, and no receipt number is used. It returns the first-payment bill to show. The real, one-transaction registration happens only when the agent
 * completes that bill (registerMember with payment_collected: true).
 */
export async function previewRegistration(company: AppCompany, user: AppUserCtx, f: Record<string, unknown>): Promise<RegistrationBillPreviewDto> {
  if (!user.agentId) fail(403, 'FORBIDDEN', 'Not allowed for this account')
  if (!(await getModules(company)).smartbuy) fail(403, 'MODULE_DISABLED', 'Smart Buy is not available.')
  const agentId = user.agentId
  const { eventId, schemeId, fullName, phone, nicCanon, confirmExisting } = parseRegistration(f)
  const agent = (await company.tp.query<Row>(`SELECT a.id, a.name, a.code, b.name AS branch_name FROM agents a LEFT JOIN branches b ON b.id = a.branch_id WHERE a.id = ? AND COALESCE(a.status,'active') = 'active' LIMIT 1`, [agentId])).rows[0]
  if (!agent) fail(403, 'FORBIDDEN', 'Not allowed for this account')
  const sch = (await company.tp.query<Row>(`SELECT * FROM chit_schemes WHERE id = ? LIMIT 1`, [schemeId])).rows[0]
  const dto = (already: boolean): RegistrationBillPreviewDto => ({
    preview: true, scheme_id: schemeId, scheme_name: String(sch?.name ?? ''), frequency: String(sch?.frequency ?? 'monthly') === 'weekly' ? 'weekly' : 'monthly', cycle_no: 1,
    amount: round2(Number(sch?.contribution_amount) || 0), customer_name: fullName, phone, company_name: company.name, branch_name: agent.branch_name ? String(agent.branch_name) : null,
    agent_name: String(agent.name ?? ''), agent_code: String(agent.code ?? ''), already_completed: already })
  if ((await company.tp.query<Row>(`SELECT id FROM smartbuy_registrations WHERE agent_id = ? AND client_event_id = ? LIMIT 1`, [agentId, eventId])).rows[0]) return dto(true)
  if (!sch || !['active', 'pending'].includes(String(sch.status))) fail(404, 'NOT_FOUND', 'This scheme is not open for joining.')
  const fee = round2(Number(sch.contribution_amount) || 0)
  if (fee > 0 && round2(Number(f.fee_amount)) !== fee) fail(409, 'FEE_CHANGED', `The first contribution of this scheme is Rs ${money(fee)}. Check the amount and try again.`)
  const closed = registrationError(sch)
  if (closed) fail(409, 'CONFLICT', closed)
  const cnt = Number((await company.tp.query<Row>(`SELECT COUNT(*) n FROM chit_members WHERE scheme_id = ? AND status <> 'withdrawn'`, [schemeId])).rows[0].n)
  if (cnt >= capacityOf(sch)) fail(409, 'SCHEME_FULL', 'This scheme is full.')
  if (nicCanon && (await company.tp.query(`SELECT 1 FROM smartbuy_registrations WHERE nic_hmac = ? LIMIT 1`, [nicHmac(nicCanon)])).rows[0]) fail(409, 'ALREADY_MEMBER', 'This NIC was already registered.')
  const ex = (await company.tp.query<Row>(`SELECT id FROM customers WHERE phone = ? ORDER BY created_at LIMIT 1`, [phone])).rows[0]
  if (ex && (await company.tp.query(`SELECT 1 FROM chit_members WHERE scheme_id = ? AND customer_id = ? AND status <> 'withdrawn' LIMIT 1`, [schemeId, String(ex.id)])).rows[0]) fail(409, 'ALREADY_MEMBER', 'This person is already a member of the scheme.')
  if (!confirmExisting && (await company.tp.query(`SELECT 1 FROM app_users WHERE phone = ? AND deleted_at IS NULL LIMIT 1`, [phone])).rows[0]) fail(409, 'ACCOUNT_EXISTS', 'This number already has an account. Confirm to add Smart Buy to it.')
  return dto(false)
}

async function replay(company: AppCompany, id: string): Promise<RegistrationResultDto> {
  const r = (await receiptOf(company, id))!
  return { id, created: false, member_id: String(r.row.member_id), customer_id: String(r.row.customer_id), member_no: r.dto.member_no, login_created: Number(r.row.login_created) === 1, invite_sms: 'replay', receipt_sms: 'replay', payment_collected: Number(r.row.payment_collected) === 1, receipt: r.dto }
}

// ───────────── manager / admin view (scope-enforced by the caller's ReportScope) ─────────────
export interface RegistrationListItem {
  id: string; created_at: string | null; agent_id: string; agent_name: string; agent_code: string | null; branch_id: string | null; branch_name: string | null
  customer_name: string; phone_masked: string | null; scheme_name: string; fee_amount: number; receipt_number: string; notes: string | null
}
const marks = (ids: string[]) => ids.map(() => '?').join(',')

/** Registrations inside the range for the people the caller may see: everyone / one branch / a list of agent ids. */
export async function registrationList(company: AppCompany, scope: ReportScope, range: ReportRange, limit = 300): Promise<RegistrationListItem[]> {
  const where = scope.kind === 'all' ? '1=1' : scope.kind === 'branch' ? 'a.branch_id = ?' : scope.ids.length ? `g.agent_id IN (${marks(scope.ids)})` : '1=0'
  const args = scope.kind === 'all' ? [] : scope.kind === 'branch' ? [scope.branchId] : scope.ids
  const { rows } = await company.tp.query<Row>(
    `SELECT g.id, g.created_at, g.agent_id, g.full_name, g.phone, g.notes, g.fee_amount, g.receipt_number, a.name AS agent_name, a.code AS agent_code, a.branch_id, b.name AS branch_name, s.name AS scheme_name
       FROM smartbuy_registrations g JOIN agents a ON a.id = g.agent_id LEFT JOIN branches b ON b.id = a.branch_id LEFT JOIN chit_schemes s ON s.id = g.scheme_id
      WHERE ${where} AND g.created_at >= ? AND g.created_at < ? ORDER BY g.created_at DESC LIMIT ${Math.min(Math.max(limit, 1), 1000)}`, [...args, range.from, range.to])
  return rows.map(r => ({
    id: String(r.id), created_at: toIso(r.created_at), agent_id: String(r.agent_id), agent_name: String(r.agent_name ?? ''), agent_code: r.agent_code ? String(r.agent_code) : null,
    branch_id: r.branch_id ? String(r.branch_id) : null, branch_name: r.branch_name ? String(r.branch_name) : null, customer_name: String(r.full_name),
    phone_masked: maskPhone(String(r.phone ?? '')), scheme_name: String(r.scheme_name ?? ''), fee_amount: round2(Number(r.fee_amount) || 0), receipt_number: String(r.receipt_number),
    notes: r.notes ? String(r.notes) : null,
  }))
}
