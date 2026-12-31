// NIC numbers are stored encrypted at rest (AES-256-GCM): customers.nic and smartbuy_registrations.nic_number.
// Key: NIC_ENCRYPTION_KEY (64 hex characters) from the server environment when set, otherwise derived from BACKUP_ENCRYPTION_KEY
// (also a 64-character hex secret from the production env) with a fixed purpose label, so the two uses never share raw key bytes.
// There is NO hard-coded or JWT-based fallback: without a key, writes fail closed instead of storing a NIC in plain text.
// Set NIC_ENCRYPTION_KEY before the first NIC is stored and never change either key afterwards, or stored NICs can no longer be read.
// The NIC is only ever decrypted for the POS Super Admin customer view. It is never put in a log, an audit entry, a text or an error.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'crypto'

const PREFIX = 'nic1:'

function key(): Buffer {
  const own = process.env.NIC_ENCRYPTION_KEY?.trim()
  if (own) {
    if (!/^[0-9a-fA-F]{64}$/.test(own)) throw new Error('NIC_ENCRYPTION_KEY must be 64 hex characters')
    return Buffer.from(own, 'hex')
  }
  const base = process.env.BACKUP_ENCRYPTION_KEY?.trim()
  if (!base || !/^[0-9a-fA-F]{64}$/.test(base)) throw new Error('An encryption key is not configured (NIC_ENCRYPTION_KEY or BACKUP_ENCRYPTION_KEY)')
  return createHmac('sha256', Buffer.from(base, 'hex')).update('nic-at-rest-v1').digest()
}

export const isEncryptedNic = (v: unknown): boolean => typeof v === 'string' && v.startsWith(PREFIX)

/** Encrypts a NIC for storage. Empty stays empty; an already encrypted value is returned as it is. Throws when no key is configured. */
export function encryptNic(plain: string | null | undefined): string | null {
  const s = plain == null ? '' : String(plain).trim()
  if (!s) return null
  if (isEncryptedNic(s)) return s
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key(), iv)
  const ct = Buffer.concat([c.update(s.toUpperCase(), 'utf8'), c.final()])
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64')
}

/** The NIC in clear, or null when it is empty, tampered with or from another key (never throws). A value that is not encrypted yet is returned as it is. */
export function decryptNic(stored: string | null | undefined): string | null {
  if (stored == null || stored === '') return null
  const s = String(stored)
  if (!isEncryptedNic(s)) return s
  try {
    const buf = Buffer.from(s.slice(PREFIX.length), 'base64')
    const d = createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12))
    d.setAuthTag(buf.subarray(12, 28))
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')
  } catch { return null }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Q = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }

/** One-time, idempotent: encrypts every NIC still stored in plain text. Never throws (a missing key only skips it, and it is logged without any value). */
export async function migrateNicsToEncrypted(db: Q): Promise<number> {
  let done = 0
  try {
    for (const [table, col] of [['customers', 'nic'], ['smartbuy_registrations', 'nic_number']] as const) {
      const { rows } = await db.query(`SELECT id, \`${col}\` AS v FROM \`${table}\` WHERE \`${col}\` IS NOT NULL AND \`${col}\` <> '' AND \`${col}\` NOT LIKE '${PREFIX}%'`)
      for (const r of rows) {
        const enc = encryptNic(String(r.v))
        if (enc) { await db.query(`UPDATE \`${table}\` SET \`${col}\` = ? WHERE id = ? AND \`${col}\` = ?`, [enc, r.id, r.v]); done++ }
      }
    }
  } catch (e) {
    console.error('[nic-encrypt] migration skipped:', (e as Error).message)
  }
  return done
}
