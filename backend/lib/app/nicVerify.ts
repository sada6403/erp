// NIC check for "buy for customer" (v1.1 M6). The NIC itself is wiped from the join request 30 days after the decision and
// never reaches the cloud customers table; what stays is a KEYED hash (HMAC-SHA256), in a cloud-only table.
// The key comes from APP_NIC_PEPPER when set, otherwise from the server's JWT secret. A plain hash would not do:
// a NIC has only a few million possible values and could be tried one by one by anyone who got the table.
import { createHmac, timingSafeEqual } from 'crypto'
import type { DbLike } from './catalogLib'
import { appSecretFor } from './context'

/**
 * 12-digit form of a Sri Lankan NIC, or null when it is not one. The old form (9 digits + V/X) and the new form (12 digits)
 * of the same person give the same value: 912345678V and 199123405678 are one NIC.
 */
export function canonicalNic(raw: unknown): string | null {
  const s = String(raw ?? '').replace(/[\s-]+/g, '').toUpperCase()
  if (/^\d{12}$/.test(s)) return s
  if (/^\d{9}[VX]$/.test(s)) return `19${s.slice(0, 2)}${s.slice(2, 5)}0${s.slice(5, 9)}`
  return null
}

function key(): string {
  return process.env.APP_NIC_PEPPER?.trim() || appSecretFor('smartbuy-nic-verifier-v1')
}

export function nicHmac(canonical: string): string {
  return createHmac('sha256', key()).update(`nic:${canonical}`).digest('hex')
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Keeps the hash for a join request. Never throws: a missing hash only means "NIC not on file" later. */
export async function storeNicVerifier(db: DbLike, requestId: string, nic: string): Promise<void> {
  const canonical = canonicalNic(nic)
  if (!canonical) return
  try {
    await db.query(
      `INSERT INTO smartbuy_nic_verifiers (request_id, nic_hmac) VALUES (?, ?) ON DUPLICATE KEY UPDATE nic_hmac = VALUES(nic_hmac)`,
      [requestId, nicHmac(canonical)])
  } catch (e) {
    console.error('[nic-verifier] not stored', (e as Error).message)
  }
}

/** Verifier key for a NIC an admin typed in (a member added at the counter has no join request to hang it on). */
const counterKey = (customerId: string) => `customer:${customerId}`

/** Does anything already stand for this customer's NIC: a hash from a join request, or one an admin entered? */
export async function nicOnFile(db: DbLike, memberIds: string[], customerId: string): Promise<{ onFile: boolean; byAdmin: boolean }> {
  const { rows } = await db.query<{ k: string }>(
    `SELECT v.request_id AS k FROM smartbuy_nic_verifiers v WHERE v.request_id = ?
     UNION SELECT v.request_id FROM smartbuy_join_requests j JOIN smartbuy_nic_verifiers v ON v.request_id = j.id
      WHERE j.customer_id = ? OR j.member_id IN (${memberIds.length ? memberIds.map(() => '?').join(',') : "''"})`,
    [counterKey(customerId), customerId, ...memberIds])
  const byAdmin = rows.some(r => String(r.k) === counterKey(customerId))
  return { onFile: rows.length > 0, byAdmin }
}

/** Admin enters the NIC for a member who has none on file. Only the keyed hash is kept. Returns false when the NIC is malformed. */
export async function storeCounterNic(db: DbLike, customerId: string, nic: string): Promise<boolean> {
  const canonical = canonicalNic(nic)
  if (!canonical) return false
  await db.query(
    `INSERT INTO smartbuy_nic_verifiers (request_id, nic_hmac) VALUES (?, ?) ON DUPLICATE KEY UPDATE nic_hmac = VALUES(nic_hmac)`,
    [counterKey(customerId), nicHmac(canonical)])
  return true
}

export type NicCheck = 'match' | 'mismatch' | 'not_on_file'

/**
 * Compares a typed NIC with what the member's join request(s) left behind. A request that still holds the NIC (inside its
 * 30 days) and has no hash yet (it was submitted before this feature) gets one now.
 */
export async function checkNic(db: DbLike, memberId: string, customerId: string, typed: unknown): Promise<NicCheck> {
  const canonical = canonicalNic(typed)
  const { rows } = await db.query<{ id: string; nic_number: string | null; purged_at: unknown; hmac: string | null }>(
    `SELECT j.id, j.nic_number, j.purged_at, v.nic_hmac AS hmac
       FROM smartbuy_join_requests j LEFT JOIN smartbuy_nic_verifiers v ON v.request_id = j.id
      WHERE j.member_id = ? OR (j.customer_id = ? AND j.status = 'approved')`, [memberId, customerId])
  const hashes: string[] = []
  for (const r of rows) {
    if (r.hmac) { hashes.push(String(r.hmac)); continue }
    const kept = canonicalNic(r.nic_number)
    if (kept && !r.purged_at) {
      await storeNicVerifier(db, String(r.id), kept)
      hashes.push(nicHmac(kept))
    }
  }
  const counter = await db.query<{ nic_hmac: string }>(`SELECT nic_hmac FROM smartbuy_nic_verifiers WHERE request_id = ?`, [counterKey(customerId)])
  for (const r of counter.rows) hashes.push(String(r.nic_hmac))
  if (!hashes.length) return 'not_on_file'
  // Always compute the typed hash, so a malformed NIC takes the same path as a wrong one.
  const typedHash = nicHmac(canonical ?? 'invalid')
  return canonical && hashes.some(h => same(h, typedHash)) ? 'match' : 'mismatch'
}
