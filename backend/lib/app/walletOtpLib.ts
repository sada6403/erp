// Spending the Smart Buy wallet needs a 6-digit code sent by SMS to the customer's own mobile (event `wallet_spend_otp`).
//
// The code proves the person holding the phone agrees to spend the money: for the customer's own checkout it is typed in the app; when an
// agent buys on behalf of a verified member the customer reads it to the agent. It is short-lived (5 minutes), single-use, limited to 3 wrong
// tries, and requests are limited (one every 45 seconds, 5 an hour per customer). The order only reserves wallet money after the code is
// right; the code is consumed inside the order transaction, so a failed order never burns it and a replayed request never needs it again.
// Only a salted hash of the code is stored; the SMS body is encrypted and wiped after sending like every other text.
import { randomInt, randomUUID } from 'crypto'
import type { AppCompany } from './context'
import { appSecretFor } from './context'
import { fail } from './http'
import { maskPhone, normalizePhone, sha256 } from './security'
import { sendSms, smsEventReady } from '../sms/smsService'

export const OTP_TTL_SECONDS = 5 * 60
export const OTP_MAX_ATTEMPTS = 3
export const OTP_RESEND_SECONDS = 45
export const OTP_PER_HOUR = 5

type Row = Record<string, unknown>
/** Salted by the row id and keyed by a server secret, so a leaked table cannot be brute-forced offline without the secret. */
export const walletOtpHash = (rowId: string, code: string): string => sha256(`${appSecretFor('wallet-otp')}:${rowId}:${code}`)

export interface WalletOtpIssued { expires_in_seconds: number; resend_in_seconds: number; phone_masked: string | null }

/**
 * Sends a fresh code to `phone` for spending `customerId`'s wallet. Earlier unused codes stop working. `requestedBy` is the app user asking
 * (the customer, or the agent sitting with them); it is only recorded.
 */
export async function requestWalletOtp(company: AppCompany, o: { customerId: string; phone: string | null; requestedBy: string }): Promise<WalletOtpIssued> {
  const local = o.phone ? normalizePhone(o.phone) : null
  if (!local) fail(409, 'NO_PHONE', 'This customer has no mobile number to send the code to.')
  // Gateway or event switched off: say so up front. Nothing is stored, so a code that cannot be sent never uses up the customer's
  // "one every 45 seconds / 5 an hour" allowance (before, every failed try counted and the person ended up locked out as well).
  if (!(await smsEventReady(company.tp, 'wallet_spend_otp'))) fail(503, 'SMS_UNAVAILABLE', 'The code could not be sent right now, so the wallet cannot be used. Pay on delivery instead, or try again later.')
  const last = (await company.tp.query<Row>(
    `SELECT TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age FROM wallet_spend_otps WHERE customer_id = ? ORDER BY created_at DESC LIMIT 1`, [o.customerId])).rows[0]
  if (last && Number(last.age) < OTP_RESEND_SECONDS) {
    fail(429, 'WALLET_OTP_TOO_SOON', `Please wait ${OTP_RESEND_SECONDS - Number(last.age)} seconds before asking for another code.`, { retry_after_seconds: OTP_RESEND_SECONDS - Number(last.age) })
  }
  const hour = Number((await company.tp.query<Row>(`SELECT COUNT(*) n FROM wallet_spend_otps WHERE customer_id = ? AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)`, [o.customerId])).rows[0]?.n) || 0
  if (hour >= OTP_PER_HOUR) fail(429, 'WALLET_OTP_LIMIT', 'Too many codes were requested. Try again in an hour.')

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const id = randomUUID()
  await company.tp.query(`UPDATE wallet_spend_otps SET used_at = NOW() WHERE customer_id = ? AND used_at IS NULL`, [o.customerId])
  await company.tp.query(
    `INSERT INTO wallet_spend_otps (id, customer_id, requested_by_user_id, code_hash, expires_at) VALUES (?,?,?,?, DATE_ADD(NOW(), INTERVAL ? SECOND))`,
    [id, o.customerId, o.requestedBy, walletOtpHash(id, code), OTP_TTL_SECONDS])
  const sent = await sendSms(company.tp, { event: 'wallet_spend_otp', phone: local, vars: { code, minutes: String(OTP_TTL_SECONDS / 60) }, key: `walletotp:${id}`, userId: o.requestedBy })
    .catch(() => 'error' as const)
  if (sent !== 'queued') {
    // no code reached (or will reach) the customer: the row is removed, so it can neither be spent nor count against the rate limits
    await company.tp.query(`DELETE FROM wallet_spend_otps WHERE id = ?`, [id])
    if (sent === 'suppressed') fail(409, 'SMS_BLOCKED', 'Text messages to this number are blocked. Ask the shop for help.')
    fail(503, 'SMS_UNAVAILABLE', 'The code could not be sent right now, so the wallet cannot be used. Pay on delivery instead, or try again later.')
  }
  if (process.env.NODE_ENV !== 'production') console.log(`[app-api dev] wallet code for customer ${o.customerId}: ${code}`)
  return { expires_in_seconds: OTP_TTL_SECONDS, resend_in_seconds: OTP_RESEND_SECONDS, phone_masked: maskPhone(local) }
}

/**
 * Checks the code the person typed. Wrong tries are counted (and kept even if the caller later rolls back). Returns the row id, which the
 * order transaction then consumes with `consumeWalletOtp`. Answers 400 WALLET_OTP_REQUIRED / WALLET_OTP_INVALID / WALLET_OTP_EXPIRED / WALLET_OTP_LOCKED.
 */
export async function checkWalletOtp(company: AppCompany, customerId: string, input: unknown): Promise<string> {
  if (typeof input !== 'string' || !/^\d{6}$/.test(input.trim())) fail(400, 'WALLET_OTP_REQUIRED', 'Enter the 6-digit code sent to the customer by SMS.')
  const code = input.trim()
  const r = (await company.tp.query<Row>(
    `SELECT id, code_hash, attempts, (expires_at < NOW()) AS expired FROM wallet_spend_otps WHERE customer_id = ? AND used_at IS NULL ORDER BY created_at DESC LIMIT 1`, [customerId])).rows[0]
  if (!r) fail(400, 'WALLET_OTP_INVALID', 'That code is not valid. Ask for a new code.')
  if (Number(r.expired) === 1) fail(400, 'WALLET_OTP_EXPIRED', 'This code has expired. Ask for a new code.')
  if (Number(r.attempts) >= OTP_MAX_ATTEMPTS) fail(400, 'WALLET_OTP_LOCKED', 'Too many wrong tries. Ask for a new code.')
  if (r.code_hash !== walletOtpHash(String(r.id), code)) {
    await company.tp.query(`UPDATE wallet_spend_otps SET attempts = attempts + 1 WHERE id = ?`, [String(r.id)])
    const left = OTP_MAX_ATTEMPTS - Number(r.attempts) - 1
    fail(400, left > 0 ? 'WALLET_OTP_INVALID' : 'WALLET_OTP_LOCKED', left > 0 ? `That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong tries. Ask for a new code.', { attempts_left: Math.max(0, left) })
  }
  return String(r.id)
}

/** Inside the order transaction: burns the code. False when something else burned it first (a concurrent order), so it cannot be used twice. */
export async function consumeWalletOtp(conn: { query: (sql: string, v?: unknown[]) => Promise<{ rows: unknown[] }> }, rowId: string): Promise<boolean> {
  const r = await conn.query(`UPDATE wallet_spend_otps SET used_at = NOW() WHERE id = ? AND used_at IS NULL AND expires_at >= NOW()`, [rowId])
  return Number((r.rows as unknown as { affectedRows?: number }).affectedRows ?? 0) > 0
}
