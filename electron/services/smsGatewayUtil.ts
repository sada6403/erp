// SMS Gateway (POS side). Pure helpers: which fields an admin may send to the cloud, and what is safe to put in the audit log.
// The Text.lk API token goes to the cloud ONCE, from this process; it is never stored on this PC, never logged and never audited.

export type Json = Record<string, unknown>

const SETTINGS_KEYS = ['provider', 'enabled', 'sender_id', 'token', 'clear_token', 'unit_cost', 'low_balance_units', 'languages'] as const

/** Only known fields, trimmed. An empty token means "keep the current one". */
export function cleanSettingsPatch(input: Json, updatedBy: string | null): Json {
  const out: Json = {}
  for (const k of SETTINGS_KEYS) {
    if (input[k] === undefined) continue
    if (k === 'token') {
      const t = String(input.token ?? '').trim()
      if (t) out.token = t
    } else if (k === 'languages') {
      const l = (Array.isArray(input.languages) ? input.languages : []).map(x => String(x).trim().toLowerCase()).filter(x => ['en', 'ta', 'si'].includes(x))
      if (l.length) out.languages = [...new Set(l)]
    } else if (k === 'enabled' || k === 'clear_token') out[k] = input[k] === true
    else if (k === 'unit_cost' || k === 'low_balance_units') out[k] = Number(input[k])
    else out[k] = String(input[k]).trim()
  }
  if (updatedBy) out.updated_by = updatedBy
  return out
}

/** What the audit log records about a settings change: which fields changed, NEVER the token itself. */
export function auditSettingsChange(patch: Json): Json {
  const { token, clear_token, updated_by: _by, ...rest } = patch
  return { ...rest, token: token ? 'replaced' : clear_token ? 'removed' : undefined }
}

export function cleanTexts(input: unknown): { en: string; ta: string; si: string } {
  const t = (input && typeof input === 'object' ? input : {}) as Json
  return { en: String(t.en ?? ''), ta: String(t.ta ?? ''), si: String(t.si ?? '') }
}

/** Audit summary of a broadcast: counts and audience only, never the message or any number. */
export function auditBroadcast(b: { audience: string; batch_id?: string }, res: Json): Json {
  return { audience: b.audience, batch_id: b.batch_id, recipients: res.recipients, queued: res.queued, total_units: res.total_units }
}

/** Sri Lankan mobile as typed by an admin: 07XXXXXXXX, 7XXXXXXXX, +947XXXXXXXX or 947XXXXXXXX. */
export function looksLikeLkMobile(v: string): boolean {
  const d = v.replace(/[\s-]/g, '')
  return /^(?:\+?94|0)?7\d{8}$/.test(d)
}

/** "n SMS part(s)" wording for the live estimate. */
export function describeUnits(units: number, cost: number | null): string {
  if (!units) return 'Nothing to send'
  const c = cost && cost > 0 ? ` · about Rs ${cost.toFixed(2)}` : ''
  return `${units} SMS unit${units === 1 ? '' : 's'}${c}`
}
