// SMS providers are pluggable: add one to PROVIDERS and it shows up in the POS settings page.
//   textlk  - Text.lk HTTP API v3 (https://app.text.lk/api/v3/sms/send, Bearer token)
//   dryrun  - sends nothing; records success. For staging/testing a template flow without spending units.
// The token is passed in per call and never logged; every error text is scrubbed of it.
import { randomUUID } from 'crypto'
import { scrubSecret } from './tokenVault'

export type SendInput = { to: string; senderId: string; message: string; token: string }
export type SendOutcome =
  | { ok: true; providerMessageId: string | null; cost: number | null; units: number | null; status: string }
  | { ok: false; error: string; retryable: boolean }
export type BalanceOutcome = { ok: true; units: number } | { ok: false; error: string; supported: boolean }

export interface SmsProvider {
  id: string
  label: string
  /** Recipient exactly as the provider wants it, from a normalised 07XXXXXXXX number. */
  recipient(local: string): string
  send(i: SendInput): Promise<SendOutcome>
  balance(token: string): Promise<BalanceOutcome>
}

const TEXTLK_BASE = process.env.TEXTLK_BASE_URL?.trim() || 'https://app.text.lk'

/** 0771234567 -> 94771234567 (Text.lk wants the country code and no "+"). */
export const toIntl = (local: string) => `94${local.replace(/^0/, '')}`

async function call(token: string, path: string, init: { method: string; body?: unknown }): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const res = await fetch(`${TEXTLK_BASE}${path}`, {
    method: init.method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15_000),
  })
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null }
}

const num = (v: unknown): number | null => { const n = Number(v); return v === null || v === undefined || v === '' || !Number.isFinite(n) ? null : n }

export const textlk: SmsProvider = {
  id: 'textlk',
  label: 'Text.lk',
  recipient: toIntl,
  async send({ to, senderId, message, token }) {
    try {
      const { status, json } = await call(token, '/api/v3/sms/send', { method: 'POST', body: { recipient: to, sender_id: senderId, type: 'plain', message } })
      // Their docs show two shapes for success: status "success" (with data.uid / cost / sms_count) and status true (data.sms_id).
      const success = status >= 200 && status < 300 && (json?.status === 'success' || json?.status === true)
      if (success) {
        const d = (json?.data ?? {}) as Record<string, unknown>
        return { ok: true, providerMessageId: String(d.uid ?? d.sms_id ?? '') || null, cost: num(d.cost), units: num(d.sms_count), status: String(d.status ?? 'accepted') }
      }
      const msg = scrubSecret(String(json?.message ?? `HTTP ${status}`), token)
      // A busy or broken provider is worth another try; a refusal (bad number, bad token, no credit) is not.
      return { ok: false, error: msg, retryable: status === 429 || status >= 500 || status === 0 }
    } catch (e) {
      return { ok: false, error: scrubSecret(e instanceof Error ? e.message : String(e), token), retryable: true }
    }
  },
  async balance(token) {
    // Text.lk's public docs do not describe a balance endpoint. These are the paths their dashboard clients use; if none answers
    // the page simply shows "not available" (the connection test then relies on a real test SMS).
    for (const path of ['/api/v3/balance', '/api/v3/profile']) {
      try {
        const { status, json } = await call(token, path, { method: 'GET' })
        if (status === 401 || status === 403) return { ok: false, error: 'The token was refused', supported: true }
        if (status < 200 || status >= 300 || !json) continue
        const d = (json.data ?? json) as Record<string, unknown>
        const units = num(d.remaining_unit ?? d.sms_balance ?? d.balance ?? d.remaining_units ?? (d.sms_unit as Record<string, unknown> | undefined)?.remaining)
        if (units !== null) return { ok: true, units }
      } catch (e) {
        return { ok: false, error: scrubSecret(e instanceof Error ? e.message : String(e), token), supported: true }
      }
    }
    return { ok: false, error: 'This provider did not report a balance', supported: false }
  },
}

export const dryrun: SmsProvider = {
  id: 'dryrun',
  label: 'Test mode (sends nothing)',
  recipient: toIntl,
  async send() { return { ok: true, providerMessageId: `dry-${randomUUID().slice(0, 8)}`, cost: null, units: null, status: 'not sent (test mode)' } },
  async balance() { return { ok: false, error: 'Test mode has no balance', supported: false } },
}

export const PROVIDERS: Record<string, SmsProvider> = { textlk, dryrun }
export const providerList = () => Object.values(PROVIDERS).map(p => ({ id: p.id, label: p.label }))
export const getProvider = (id: string): SmsProvider | null => PROVIDERS[id] ?? null
