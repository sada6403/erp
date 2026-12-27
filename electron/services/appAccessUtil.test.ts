import { describe, it, expect } from 'vitest'
import { isSafeWhatsAppUrl, matchAppUser, buildUnifiedRows, displayRoles, AGENT_WARNING, normalizePhone, PendingChatStore, PENDING_TTL_MS, type AppUserRow } from './appAccessUtil'

describe('normalizePhone', () => {
  it('normalises Sri Lankan mobiles', () => {
    expect(normalizePhone('0771234567')).toBe('0771234567')
    expect(normalizePhone('+94 77 123 4567')).toBe('0771234567')
    expect(normalizePhone('771234567')).toBe('0771234567')
    expect(normalizePhone('0094771234567')).toBe('0771234567')
  })
  it('rejects landlines and junk', () => {
    expect(normalizePhone('0112345678')).toBeNull()
    expect(normalizePhone('')).toBeNull()
    expect(normalizePhone(null)).toBeNull()
  })
})

describe('isSafeWhatsAppUrl', () => {
  it('accepts https wa.me click-to-chat links', () => {
    expect(isSafeWhatsAppUrl('https://wa.me/94771234567?text=Hello%20there')).toBe(true)
  })
  it('rejects everything else', () => {
    for (const u of ['http://wa.me/94771234567', 'https://wa.me.evil.com/94771234567', 'https://evil.com/wa.me/94771234567',
      'https://user@wa.me/94771234567', 'file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'https://wa.me/abc', '', 'not a url'])
      expect(isSafeWhatsAppUrl(u)).toBe(false)
  })
})

describe('matchAppUser', () => {
  const users: AppUserRow[] = [
    { user_id: 'u1', name: 'A', phone: '0771234567', agent_code: null, status: 'active' },
    { user_id: 'u2', name: 'B', phone: '0712223333', agent_code: 'AG-01', status: 'active' },
  ]
  it('matches agents by code (case-insensitive)', () => {
    expect(matchAppUser(users, { kind: 'agent', code: 'ag-01' })?.user_id).toBe('u2')
  })
  it('matches customers by normalised phone', () => {
    expect(matchAppUser(users, { kind: 'smartbuy', phone: '+94771234567' })?.user_id).toBe('u1')
    expect(matchAppUser(users, { kind: 'customer', phone: 'abc' })).toBeNull()
  })
})

describe('PendingChatStore', () => {
  it('is one-shot and expires', () => {
    let t = 0
    const s = new PendingChatStore(() => t)
    s.put('a', 'https://wa.me/94771234567?text=x')
    expect(s.take('a')).toContain('wa.me')
    expect(s.take('a')).toBeNull()
    s.put('b', 'https://wa.me/94771234567?text=y')
    t += PENDING_TTL_MS + 1
    expect(s.take('b')).toBeNull()
  })
})

describe('buildUnifiedRows (P6a)', () => {
  const cand = (over: Record<string, unknown>) => ({
    key: 'k', kind: 'agent' as const, name: 'N', phone: '0771234567', code: null, branch_id: 'b1', branch_name: 'Main', ...over,
  })
  const user = (over: Record<string, unknown>) => ({ user_id: 'u', name: 'U', phone: null, agent_code: null, status: 'active' as const, roles: [] as string[], ...over })
  const pos = (staff: string, level: string, boss: string | null = null, bossName: string | null = null) => [staff, { staff_id: staff, level, reports_to: boss, reports_to_name: bossName }] as const

  it('puts the app roles and the sales-team position on the person\'s row', () => {
    const rows = buildUnifiedRows(
      [cand({ key: 'agent:a1', agent_id: 'a1', name: 'Ruwan', code: 'AG1' })],
      [user({ user_id: 'u1', agent_code: 'AG1', roles: ['agent', 'customer'] })],
      [{ id: 'a1', code: 'AG1', status: 'active', name: 'Ruwan' }],
      new Map([pos('a1', 'regional_manager', 'd1', 'Director Dee')]),
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].roles).toEqual(['agent', 'customer', 'manager'])
    expect(rows[0].position).toMatchObject({ level: 'regional_manager', reports_to_name: 'Director Dee' })
    expect(rows[0].warning).toBeNull()
    expect(rows[0].user?.user_id).toBe('u1')
  })

  it('a field officer is not shown as a manager, and an agent off the team has no position', () => {
    const rows = buildUnifiedRows(
      [cand({ key: 'agent:a1', agent_id: 'a1', code: 'AG1' }), cand({ key: 'agent:a2', agent_id: 'a2', code: 'AG2' })],
      [user({ user_id: 'u1', agent_code: 'AG1', roles: ['agent'] }), user({ user_id: 'u2', agent_code: 'AG2', roles: ['agent'] })],
      [], new Map([pos('a1', 'field_officer', 'm1', 'Boss')]),
    )
    expect(rows[0].roles).toEqual(['agent'])
    expect(rows[1].position).toBeNull()
    expect(rows[1].position_known).toBe(true)
  })

  it('says the position is unknown (not "none") when the hierarchy could not be read', () => {
    const [r] = buildUnifiedRows([cand({ agent_id: 'a1', code: 'AG1' })], [], [], null)
    expect(r.position).toBeNull()
    expect(r.position_known).toBe(false)
  })

  it('warns about an app account whose agent was deactivated, and lists it even though the agent is not a candidate', () => {
    const rows = buildUnifiedRows(
      [], [user({ user_id: 'u9', name: 'Old Agent', agent_code: 'AG9', roles: ['agent'], phone: '0779990000' })],
      [{ id: 'a9', code: 'AG9', status: 'inactive', name: 'Old Agent', branch_id: 'b1', branch_name: 'Main' }],
      new Map([pos('a9', 'branch_manager')]),
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ orphan: true, key: 'user:u9', agent_id: 'a9', branch_name: 'Main' })
    expect(rows[0].warning).toBe(AGENT_WARNING.inactive)
    expect(rows[0].position?.level).toBe('branch_manager') // still shown, so the admin can see what they held
  })

  it('warns differently when no agent record matches at all', () => {
    const [r] = buildUnifiedRows([], [user({ user_id: 'u8', agent_code: 'GONE', roles: ['agent'] })], [], null)
    expect(r.warning).toBe(AGENT_WARNING.missing)
    expect(r.agent_id).toBeUndefined()
  })

  it('does not list unmatched customer-only accounts, and a matched active agent has no warning', () => {
    const rows = buildUnifiedRows(
      [cand({ key: 'agent:a1', agent_id: 'a1', code: 'AG1' })],
      [user({ user_id: 'u1', agent_code: 'AG1', roles: ['agent'] }), user({ user_id: 'u2', phone: '0712223344', roles: ['customer'] })],
      [{ id: 'a1', code: 'AG1', status: 'active', name: 'A' }], new Map(),
    )
    expect(rows.map(r => r.key)).toEqual(['agent:a1'])
    expect(rows[0].warning).toBeNull()
  })
})

describe('displayRoles', () => {
  it('only shows known roles, and "manager" only for an agent above field-officer level', () => {
    expect(displayRoles(['agent', 'weird'], 'director')).toEqual(['agent', 'manager'])
    expect(displayRoles(['customer'], 'director')).toEqual(['customer'])
    expect(displayRoles(['agent'], 'field_officer')).toEqual(['agent'])
    expect(displayRoles(undefined, null)).toEqual([])
  })
})
