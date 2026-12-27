// The SMS API token (and queued message bodies / numbers) are stored encrypted at rest with AES-256-GCM.
// Key: SMS_TOKEN_KEY from the environment when set, otherwise derived from the server's JWT secret (same fallback and the same
// caveat as the NIC key: set SMS_TOKEN_KEY before the JWT secret is ever rotated, or stored values can no longer be read).
// The token is never logged, never returned by an API (only mask()), and never put in an error message.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'crypto'

function key(): Buffer {
  const raw = process.env.SMS_TOKEN_KEY?.trim()
  const material = raw || createHmac('sha256', process.env.JWT_SECRET || 'change-me-in-production').update('sms-token-v1').digest('hex')
  return createHash('sha256').update(material).digest()
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key(), iv)
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${ct.toString('base64')}`
}

/** Returns null when the value is missing, from another key, or tampered with (never throws). */
export function decryptSecret(stored: string | null | undefined): string | null {
  if (!stored) return null
  const [v, iv, tag, ct] = String(stored).split(':')
  if (v !== 'v1' || !iv || !tag || !ct) return null
  try {
    const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'))
    d.setAuthTag(Buffer.from(tag, 'base64'))
    return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8')
  } catch { return null }
}

/** What an admin may see of a token: the last 4 characters. */
export function maskSecret(plain: string | null | undefined): string {
  const s = String(plain ?? '')
  if (!s) return ''
  return s.length > 8 ? `••••••••${s.slice(-4)}` : '••••••••'
}

/** Removes a secret (and anything shaped like a bearer token) from text before it is stored or shown. */
export function scrubSecret(text: string, secret?: string | null): string {
  let t = String(text ?? '')
  if (secret && secret.length >= 6) t = t.split(secret).join('[token]')
  return t.replace(/Bearer\s+[A-Za-z0-9._|-]{8,}/gi, 'Bearer [token]').slice(0, 300)
}
