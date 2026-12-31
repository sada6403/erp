import { describe, it, expect, vi } from 'vitest'
import { computeAndRecordCommission } from './commissionEngine'

// A member whose scheme commission was already paid when the agent added them in the app ('scheme_join' ledger row) earns nothing more at redemption.
function fakeDb(hasJoinRow: boolean) {
  const prepared: string[] = []
  const db = {
    prepare: (sql: string) => { prepared.push(sql); return { get: () => (sql.includes("notes='scheme_join'") && hasJoinRow ? { 1: 1 } : undefined), all: () => [], run: vi.fn() } },
  }
  return { db: db as never, prepared }
}
const opts = { sourceTable: 'chit_members', sourceId: 'inv1', productId: null, schemeId: 's1', memberId: 'm1', registrationAgentId: 'a1', salesAgentId: null, amount: 10000, branchId: 'b1' }

describe('commission engine: scheme join guard', () => {
  it('pays nothing and writes nothing when the member already has a scheme_join commission', () => {
    const { db, prepared } = fakeDb(true)
    const r = computeAndRecordCommission(db, opts)
    expect(r.totalCommission).toBe(0)
    expect(r.enqueue).toHaveLength(0)
    expect(prepared.some(s => s.includes('INSERT INTO commission_ledger'))).toBe(false)
  })
  it('does not short-circuit when there is no scheme_join row (it goes on to look up the rules)', () => {
    const { db, prepared } = fakeDb(false)
    computeAndRecordCommission(db, opts)
    expect(prepared.some(s => s.includes('FROM commission_rules'))).toBe(true)
  })
})
