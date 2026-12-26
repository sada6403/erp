// Agent buys for a customer (v1.1 M6): NIC + registered mobile check, a short-lived verified session, then quote / order
// on that customer's behalf. Ownership is always the agent's own members (chit_members.agent_id), never taken from the client.
import { randomBytes, randomUUID } from 'crypto'
import type { AppCompany, AppUserCtx } from './context'
import { fail, only, reqStr, optStr, toIso, round2 } from './http'
import { normalizePhone } from './security'
import { loadProfileMember, type ProfileMember } from './memberProfileLib'
import { checkNic } from './nicVerify'
import { availableWalletCents } from '../walletSync'
import type { QueryClient } from '../db'
import { buildQuote, createOrder, parseCart, type ProxyCtx } from './ordersLib'
import { memberWalletAllowed } from './featureLib'
import type { OrderDto, QuoteResponse } from './contracts/orders'
import type { ProxyOrderDto, ProxyOrdersResponse, ProxySessionDto } from './contracts/agent'

export const SESSION_MINUTES = 30
export const MAX_FAILED_ATTEMPTS = 5
export const LOCK_WINDOW_MINUTES = 15

type Row = Record<string, unknown>

async function walletBlock(company: AppCompany, customerId: string): Promise<ProxySessionDto['wallet']> {
  const w = await availableWalletCents(company.tp as unknown as QueryClient, customerId, false)
  return { balance: w.ledger / 100, reserved: w.held / 100, available: w.available / 100 }
}

function addressOf(m: ProfileMember): ProxySessionDto['address'] {
  return { recipient_name: m.customer_name, phone: m.phone, line1: m.address }
}

/**
 * Both the NIC and the registered mobile must match the member's record, or nothing happens. The answer never says which one
 * was wrong, and 5 wrong tries in 15 minutes lock this agent out of this member for the rest of the window.
 */
export async function startProxySession(company: AppCompany, user: AppUserCtx, memberId: string, body: Record<string, unknown>): Promise<ProxySessionDto> {
  only(body, ['nic', 'phone'])
  const nic = reqStr(body.nic, 'nic', 9, 20)
  const phone = reqStr(body.phone, 'phone', 7, 20)
  const m = await loadProfileMember(company, user, memberId) // 404 for anyone else's member, 403 when Smart Buy is off
  const agentId = String(user.agentId)
  if (m.status === 'withdrawn') fail(409, 'CONFLICT', 'This member has withdrawn.')

  const failed = await company.tp.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM agent_proxy_attempts
      WHERE agent_id = ? AND member_id = ? AND ok = 0 AND created_at > DATE_SUB(NOW(), INTERVAL ${LOCK_WINDOW_MINUTES} MINUTE)`, [agentId, memberId])
  if (Number(failed.rows[0]?.n) >= MAX_FAILED_ATTEMPTS) {
    fail(429, 'RATE_LIMITED', `Too many wrong tries. Try again in ${LOCK_WINDOW_MINUTES} minutes.`)
  }

  const registered = normalizePhone(m.phone ?? '')
  const phoneOk = !!registered && normalizePhone(phone) === registered
  const nicState = await checkNic(company.tp, m.id, m.customer_id, nic)
  if (nicState === 'not_on_file') {
    // Nothing to compare with (a member added at the counter, or joined before NIC checks and already wiped): not a wrong try.
    fail(409, 'NIC_NOT_ON_FILE', 'This member has no NIC on file for verification. Ask the branch to update the member.')
  }
  const ok = phoneOk && nicState === 'match'
  await company.tp.query(`INSERT INTO agent_proxy_attempts (id, agent_id, member_id, ok) VALUES (?, ?, ?, ?)`, [randomUUID(), agentId, memberId, ok ? 1 : 0])
  if (!ok) fail(403, 'VERIFICATION_FAILED', 'The NIC and mobile number do not match this member.')

  const id = randomBytes(24).toString('hex')
  const expires = new Date(Date.now() + SESSION_MINUTES * 60_000)
  await company.tp.query(
    `INSERT INTO agent_proxy_sessions (id, agent_id, member_id, customer_id, expires_at)
     VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ${SESSION_MINUTES} MINUTE))`, // the database clock decides, not the app server's
    [id, agentId, memberId, m.customer_id])
  return {
    session_id: id, member_id: m.id, customer_name: m.customer_name, expires_at: expires.toISOString(),
    wallet: await walletBlock(company, m.customer_id), address: addressOf(m),
  }
}

/** The caller's live session, with its member re-checked (still theirs, Smart Buy still on). 403 PROXY_SESSION_INVALID otherwise. */
export async function requireProxySession(company: AppCompany, user: AppUserCtx, sessionId: string): Promise<{ m: ProfileMember; sessionId: string }> {
  if (!user.agentId) fail(403, 'FORBIDDEN', 'Not allowed for this account')
  const { rows } = await company.tp.query<Row>(
    `SELECT member_id, ended_at FROM agent_proxy_sessions WHERE id = ? AND agent_id = ? LIMIT 1`, [sessionId, user.agentId])
  const s = rows[0]
  if (!s || s.ended_at) fail(403, 'PROXY_SESSION_INVALID', 'Verify the customer again to continue.')
  const live = await company.tp.query(`SELECT 1 FROM agent_proxy_sessions WHERE id = ? AND expires_at > NOW() AND ended_at IS NULL`, [sessionId])
  if (!live.rows[0]) fail(403, 'PROXY_SESSION_INVALID', 'Verify the customer again to continue.')
  let m: ProfileMember
  try { m = await loadProfileMember(company, user, String(s.member_id)) } catch { fail(403, 'PROXY_SESSION_INVALID', 'Verify the customer again to continue.') }
  if (m.status === 'withdrawn') fail(403, 'PROXY_SESSION_INVALID', 'Verify the customer again to continue.')
  return { m, sessionId }
}

export async function endProxySession(company: AppCompany, user: AppUserCtx, sessionId: string): Promise<void> {
  if (!user.agentId) fail(403, 'FORBIDDEN', 'Not allowed for this account')
  await company.tp.query(`UPDATE agent_proxy_sessions SET ended_at = NOW() WHERE id = ? AND agent_id = ? AND ended_at IS NULL`, [sessionId, user.agentId])
}

export async function proxyQuote(company: AppCompany, user: AppUserCtx, sessionId: string, body: Record<string, unknown>): Promise<QuoteResponse> {
  only(body, ['items', 'branch_id'])
  const { m } = await requireProxySession(company, user, sessionId)
  const q = await buildQuote(company, parseCart(body.items), optStr(body.branch_id, 'branch_id', 191), (await memberWalletAllowed(company.tp, m.customer_id)) ? m.customer_id : null)
  return { ...q, payment_methods: ['cod'] } // wallet and cash on delivery only
}

function ctxOf(m: ProfileMember, user: AppUserCtx, agentName: string): ProxyCtx {
  return {
    agentId: String(user.agentId), agentName, memberId: m.id, customerId: m.customer_id,
    customerName: m.customer_name, customerPhone: m.phone, customerAddress: m.address,
  }
}

export async function proxyCreateOrder(
  company: AppCompany, user: AppUserCtx, sessionId: string, body: Record<string, unknown>, idemKey: string, origin: string
): Promise<{ status: number; body: OrderDto }> {
  only(body, ['items', 'branch_id', 'wallet_amount', 'wallet_otp', 'notes', 'expected_total', 'address'])
  const { m } = await requireProxySession(company, user, sessionId)
  const a = await company.tp.query<{ name: string }>(`SELECT name FROM agents WHERE id = ?`, [user.agentId])
  return createOrder(company, user, { ...body, payment_method: 'cod' }, idemKey, origin, ctxOf(m, user, a.rows[0]?.name ?? 'your agent'))
}

/** Orders this agent placed for one of their members, newest first. */
export async function listProxyOrders(company: AppCompany, user: AppUserCtx, memberId: string): Promise<ProxyOrdersResponse> {
  const m = await loadProfileMember(company, user, memberId)
  const { rows } = await company.tp.query<Row>(
    `SELECT o.id, o.order_number, o.status, o.total_amount, o.wallet_amount, o.created_at, o.customer_name
       FROM customer_orders o WHERE o.placed_by_agent_id = ? AND o.on_behalf_of_customer_id = ?
      ORDER BY o.created_at DESC, o.id DESC LIMIT 50`, [user.agentId, m.customer_id])
  const items: ProxyOrderDto[] = rows.map(o => ({
    id: String(o.id), order_number: String(o.order_number), status: String(o.status), total_amount: Number(o.total_amount),
    wallet_amount: Number(o.wallet_amount) || 0, cod_amount: round2(Number(o.total_amount) - (Number(o.wallet_amount) || 0)),
    created_at: toIso(o.created_at) as string, customer_name: m.customer_name,
  }))
  return { items }
}
