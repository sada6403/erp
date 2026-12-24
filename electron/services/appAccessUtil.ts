// Pure helpers for the App Access feature (no electron imports so they are unit-testable).

/** Mirrors backend/lib/app/security.ts normalizePhone: Sri Lankan mobile -> 07XXXXXXXX or null. */
export function normalizePhone(raw: unknown): string | null {
  let d = String(raw ?? '').replace(/[^\d+]/g, '')
  d = d.replace(/^\+/, '')
  if (d.startsWith('0094')) d = d.slice(4)
  else if (d.startsWith('94') && d.length === 11) d = d.slice(2)
  if (d.length === 9) d = '0' + d
  return /^07\d{8}$/.test(d) ? d : null
}

/** Only https://wa.me/<digits>?text=... may be handed to the OS shell. */
export function isSafeWhatsAppUrl(raw: unknown): boolean {
  try {
    const u = new URL(String(raw))
    return u.protocol === 'https:' && u.hostname === 'wa.me' && u.username === '' && u.password === '' && u.port === ''
      && /^\/\d{8,15}$/.test(u.pathname)
  } catch {
    return false
  }
}

export type AppAccessKind = 'customer' | 'smartbuy' | 'agent'

export interface AppUserRow {
  user_id: string
  name: string
  phone: string | null
  agent_code: string | null
  status: 'active' | 'locked' | 'disabled'
  [k: string]: unknown
}

/** Find the app account that belongs to a local candidate (agent by code, customer by phone). */
export function matchAppUser<T extends AppUserRow>(
  users: readonly T[],
  cand: { kind: AppAccessKind; code?: string | null; phone?: string | null }
): T | null {
  if (cand.kind === 'agent') {
    const code = String(cand.code || '').trim().toUpperCase()
    if (!code) return null
    return users.find(u => u.agent_code && u.agent_code.toUpperCase() === code) || null
  }
  const phone = normalizePhone(cand.phone)
  if (!phone) return null
  return users.find(u => !u.agent_code && normalizePhone(u.phone) === phone)
    || users.find(u => normalizePhone(u.phone) === phone) || null
}

export const PENDING_TTL_MS = 30 * 60 * 1000

/**
 * Holds click-to-chat URLs (which embed a temporary password) in main-process memory only.
 * The renderer receives an opaque dispatch id, never the password or the URL.
 */
export class PendingChatStore {
  private map = new Map<string, { url: string; at: number }>()
  constructor(private now: () => number = Date.now) {}
  put(id: string, url: string): void {
    this.sweep()
    this.map.set(id, { url, at: this.now() })
  }
  /** One-shot: returns the URL and forgets it. */
  take(id: string): string | null {
    this.sweep()
    const v = this.map.get(id)
    if (!v) return null
    this.map.delete(id)
    return v.url
  }
  size(): number { this.sweep(); return this.map.size }
  private sweep(): void {
    const t = this.now()
    for (const [k, v] of this.map) if (t - v.at > PENDING_TTL_MS) this.map.delete(k)
  }
}

// ── P6a: one row per person, with the app account's roles and the sales-team position next to it ──────────────────

export const AGENT_WARNING = {
  inactive: 'This person has an app account but their agent record is deactivated. The app already takes the agent role away; disable the account or reactivate the agent.',
  missing: 'This person has an app account but no matching agent record on this POS. The app already takes the agent role away; disable the account or fix the agent record.',
} as const

export interface StaffPosition {
  staff_id: string
  level: string
  reports_to: string | null
  reports_to_name: string | null
}
export interface LocalAgentLite { id: string; code: string | null; status: string | null; name: string; phone?: string | null; branch_id?: string | null; branch_name?: string | null }
export interface CandidateLite {
  key: string; kind: AppAccessKind; customer_id?: string; agent_id?: string
  name: string; phone: string | null; code: string | null; branch_id: string | null; branch_name: string | null
}
export interface UnifiedUser extends AppUserRow { roles?: unknown }
export interface UnifiedRow extends CandidateLite {
  valid_phone: boolean; orphan: boolean; roles: string[]; position: StaffPosition | null; position_known: boolean
  warning: string | null; user: UnifiedUser | null
}

/** Roles as the admin should read them: the stored app roles, plus "manager" when the person sits above field-officer level. */
export function displayRoles(roles: unknown, level: string | null | undefined): string[] {
  const base = Array.isArray(roles) ? roles.map(String).filter(r => ['customer', 'smartbuy', 'agent'].includes(r)) : []
  return level && level !== 'field_officer' && base.includes('agent') ? [...base, 'manager'] : base
}

/**
 * Merges the POS people, the cloud's app accounts and the sales-team assignments into rows. App accounts that belong to an
 * agent but match no ACTIVE agent here are listed too (otherwise nobody could see them), flagged with a warning.
 * `positions` is null when the hierarchy could not be read: the level columns then show "unknown", never "none".
 */
export function buildUnifiedRows(
  candidates: readonly CandidateLite[], users: readonly UnifiedUser[], allAgents: readonly LocalAgentLite[], positions: Map<string, StaffPosition> | null,
) {
  const used = new Set<string>()
  const posOf = (agentId: string | undefined | null) => (agentId && positions ? positions.get(agentId) ?? null : null)
  const rows = candidates.map((c): UnifiedRow => {
    const u = matchAppUser(users, { kind: c.kind, code: c.code, phone: c.phone })
    if (u) used.add(u.user_id)
    const pos = c.kind === 'agent' ? posOf(c.agent_id) : null
    return {
      ...c,
      valid_phone: Boolean(normalizePhone(c.phone)),
      orphan: false,
      roles: displayRoles(u?.roles, pos?.level),
      position: pos,
      position_known: positions !== null,
      warning: null,
      user: u,
    }
  })
  const byCode = new Map(allAgents.filter(a => a.code).map(a => [String(a.code).toUpperCase(), a]))
  for (const u of users) {
    if (used.has(u.user_id)) continue
    const isAgentAccount = Boolean(u.agent_code) || (Array.isArray(u.roles) && u.roles.includes('agent'))
    if (!isAgentAccount) continue
    const ag = u.agent_code ? byCode.get(String(u.agent_code).toUpperCase()) : undefined
    const pos = posOf(ag?.id)
    rows.push({
      key: `user:${u.user_id}`, kind: 'agent' as AppAccessKind, agent_id: ag?.id, customer_id: undefined,
      name: u.name, phone: u.phone, code: u.agent_code, branch_id: ag?.branch_id ?? null, branch_name: ag?.branch_name ?? null,
      valid_phone: false, orphan: true, roles: displayRoles(u.roles, pos?.level), position: pos, position_known: positions !== null,
      warning: ag ? AGENT_WARNING.inactive : AGENT_WARNING.missing, user: u,
    })
  }
  return rows
}
