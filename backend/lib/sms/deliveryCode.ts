// Delivery verification / hand-over code: issued (and sent by SMS) when an order goes out for delivery, checked by the app's delivery
// completion and by the POS. The code is the order's existing 4-digit delivery code (the one the customer also sees in the app), so
// there is only ever ONE code per order. What this adds: it EXPIRES, a WRONG-TRY limit per issued code, and a record of when it
// was verified. There is no login OTP anywhere in this feature.
import { createHash, randomUUID, timingSafeEqual } from 'crypto'
import { deliveryOtp } from '../app/security'
import { sendSms, type Q } from './smsService'

export const CODE_TTL_HOURS = 48
export const MAX_WRONG_TRIES = 5
type Row = Record<string, unknown>

const hashOf = (orderId: string, code: string) => createHash('sha256').update(`delivery:${orderId}:${code}`).digest('hex')
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y) }

/**
 * Starts a fresh code window for the order (older windows stop working) and, when `sms` is given, texts the code.
 * `sms.key` keeps an automatic send once per event; pass a new key to deliberately re-send.
 */
export async function issueDeliveryCode(db: Q, orderId: string, sms?: { phone: string | null | undefined; orderNumber: string; key: string; userId?: string | null }) {
  const code = deliveryOtp(orderId)
  await db.query(`UPDATE delivery_verification SET superseded_at = NOW() WHERE order_id = ? AND superseded_at IS NULL`, [orderId])
  const id = randomUUID()
  await db.query(`INSERT INTO delivery_verification (id, order_id, code_hash, expires_at) VALUES (?,?,?, DATE_ADD(NOW(), INTERVAL ${CODE_TTL_HOURS} HOUR))`, [id, orderId, hashOf(orderId, code)])
  const sent = sms ? await sendSms(db, { event: 'delivery_code', phone: sms.phone, vars: { order: sms.orderNumber, code }, key: sms.key, userId: sms.userId }) : null
  return { id, sms: sent }
}

export type CodeCheck = 'ok' | 'wrong' | 'expired' | 'locked' | 'no_code'

/**
 * 'no_code' means no window was ever issued for this order (an order from before this feature): the caller falls back to the
 * old always-valid check. Otherwise the newest window decides: expired, too many wrong tries, or compared in constant time.
 */
export async function verifyDeliveryCode(db: Q, orderId: string, input: string): Promise<CodeCheck> {
  const { rows } = await db.query(
    `SELECT id, code_hash, attempts, verified_at, superseded_at, (expires_at < NOW()) AS expired FROM delivery_verification WHERE order_id = ? AND superseded_at IS NULL ORDER BY created_at DESC LIMIT 1`, [orderId])
  const r = rows[0] as Row | undefined
  if (!r) return 'no_code'
  if (r.verified_at) return /^\d{4}$/.test(input) && same(hashOf(orderId, input), String(r.code_hash)) ? 'ok' : 'wrong'
  if (Number(r.expired) === 1) return 'expired'
  if (Number(r.attempts) >= MAX_WRONG_TRIES) return 'locked'
  if (/^\d{4}$/.test(input) && same(hashOf(orderId, input), String(r.code_hash))) {
    await db.query(`UPDATE delivery_verification SET verified_at = NOW() WHERE id = ?`, [r.id])
    return 'ok'
  }
  // Counted in one statement so two quick wrong tries cannot both read the old number.
  await db.query(`UPDATE delivery_verification SET attempts = attempts + 1 WHERE id = ?`, [r.id])
  return Number(r.attempts) + 1 >= MAX_WRONG_TRIES ? 'locked' : 'wrong'
}
