// Test helper: plants a known wallet-spend code for a customer (the real code only exists in an SMS), mirroring lib/app/walletOtpLib.ts hashing.
import { createHmac, createHash, randomUUID } from 'node:crypto'
const secret = () => createHmac('sha256', process.env.JWT_SECRET || 'change-me-in-production').update('wallet-otp').digest('hex')
export const otpHash = (id, code) => createHash('sha256').update(`${secret()}:${id}:${code}`).digest('hex')
/** Inserts a usable row (valid for a day so server/test time zones cannot matter) and returns the code to send. */
export async function plantOtp(db, customerId, { code = '123456', attempts = 0, expired = false, used = false } = {}) {
  const id = randomUUID()
  await db.query(`INSERT INTO wallet_spend_otps (id, customer_id, code_hash, attempts, expires_at, used_at) VALUES (?,?,?,?, ${expired ? 'DATE_SUB(NOW(), INTERVAL 2 DAY)' : 'DATE_ADD(NOW(), INTERVAL 1 DAY)'}, ${used ? 'NOW()' : 'NULL'})`, [id, customerId, otpHash(id, code), attempts])
  return { id, code }
}
