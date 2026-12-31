// Forgot password by SMS: a 6-digit code texted to the account's own mobile (event `password_reset_otp`), then the new password.
//
// Short life (10 minutes), single use, 5 wrong tries, and requests are limited per account (one every 45 seconds, 5 an hour) on top of the
// per-IP auth limiter on the routes. Only a keyed hash of the code is stored; the code and the new password are never logged. The SMS body is
// encrypted and wiped after sending like every other text. When the gateway or the event is off nothing is stored and the caller falls back
// to the email code / branch request, so the flow keeps working with the gateway switched off.
import { randomInt, randomUUID } from 'crypto'
import type { AppCompany } from './context'
import { appSecretFor } from './context'
import { fail } from './http'
import { normalizePhone, sha256 } from './security'
import { sendSms, smsEventReady } from '../sms/smsService'

export const RESET_OTP_TTL_SECONDS = 10 * 60
export const RESET_OTP_MAX_ATTEMPTS = 5
export const RESET_OTP_RESEND_SECONDS = 45
export const RESET_OTP_PER_HOUR = 5

type Row = Record<string, unknown>
export const resetOtpHash = (rowId: string, userId: string, code: string): string => sha256(`${appSecretFor('reset-otp')}:${rowId}:${userId}:${code}`)

/** True when the gateway AND the password_reset_otp event are on (so a code can actually be delivered). */
export const resetSmsReady = (company: AppCompany): Promise<boolean> => smsEventReady(company.tp, 'password_reset_otp')

export type ResetOtpResult = 'sent' | 'unavailable' | 'throttled'

/** Texts a fresh code to the account's phone. Earlier unused codes stop working. Never throws for rate limits (the caller answers generically). */
export async function sendResetOtp(company: AppCompany, user: Record<string, unknown>): Promise<ResetOtpResult> {
  const local = user.phone ? normalizePhone(String(user.phone)) : null
  if (!local) return 'unavailable'
  if (!(await resetSmsReady(company))) return 'unavailable'
  const uid = String(user.id)
  const last = (await company.tp.query<Row>(
    `SELECT TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age FROM password_reset_otps WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`, [uid])).rows[0]
  if (last && Number(last.age) < RESET_OTP_RESEND_SECONDS) return 'throttled'
  const hour = Number((await company.tp.query<Row>(`SELECT COUNT(*) n FROM password_reset_otps WHERE user_id = ? AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)`, [uid])).rows[0]?.n) || 0
  if (hour >= RESET_OTP_PER_HOUR) return 'throttled'

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const id = randomUUID()
  await company.tp.query(`UPDATE password_reset_otps SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL`, [uid])
  await company.tp.query(
    `INSERT INTO password_reset_otps (id, user_id, code_hash, expires_at) VALUES (?,?,?, DATE_ADD(NOW(), INTERVAL ? SECOND))`,
    [id, uid, resetOtpHash(id, uid, code), RESET_OTP_TTL_SECONDS])
  const sent = await sendSms(company.tp, { event: 'password_reset_otp', phone: local, vars: { code, minutes: String(RESET_OTP_TTL_SECONDS / 60) }, key: `pwreset:${id}`, userId: uid })
    .catch(() => 'error' as const)
  if (sent !== 'queued') {
    // nothing reached the person: the row is removed so it can neither be used nor count against the limits
    await company.tp.query(`DELETE FROM password_reset_otps WHERE id = ?`, [id])
    return 'unavailable'
  }
  return 'sent'
}

/** Is there an unused, SMS-issued code for this user (so the reset route knows to check it instead of the email code)? */
export async function hasOpenResetOtp(company: AppCompany, userId: string): Promise<boolean> {
  return Boolean((await company.tp.query<Row>(`SELECT id FROM password_reset_otps WHERE user_id = ? AND used_at IS NULL AND expires_at >= NOW() LIMIT 1`, [userId])).rows[0])
}

/** Verifies and burns the code. Wrong tries are counted. Throws CODE_INVALID / CODE_EXPIRED. */
export async function consumeResetOtp(company: AppCompany, userId: string, input: string): Promise<void> {
  const r = (await company.tp.query<Row>(
    `SELECT id, code_hash, attempts, (expires_at < NOW()) AS expired FROM password_reset_otps WHERE user_id = ? AND used_at IS NULL ORDER BY created_at DESC LIMIT 1`, [userId])).rows[0]
  if (!r) fail(400, 'CODE_INVALID', 'Invalid or expired code')
  if (Number(r.expired) === 1) fail(400, 'CODE_EXPIRED', 'This code has expired. Request a new one.')
  if (Number(r.attempts) >= RESET_OTP_MAX_ATTEMPTS) fail(400, 'CODE_EXPIRED', 'Too many attempts. Request a new code.')
  if (r.code_hash !== resetOtpHash(String(r.id), userId, input)) {
    await company.tp.query(`UPDATE password_reset_otps SET attempts = attempts + 1 WHERE id = ?`, [String(r.id)])
    fail(400, 'CODE_INVALID', 'Incorrect code')
  }
  const u = await company.tp.query(`UPDATE password_reset_otps SET used_at = NOW() WHERE id = ? AND used_at IS NULL`, [String(r.id)])
  if (Number((u.rows as unknown as { affectedRows?: number }).affectedRows ?? 0) < 1) fail(400, 'CODE_INVALID', 'Invalid or expired code')
}
