import { describe, expect, it } from 'vitest'
import { awardEmptyReason, groupRounds, needsProductPick, roundBadge } from './awardRounds'

const w = (over: Record<string, unknown>) => ({ scheme_id: 's1', scheme_name: 'Gold', scheme_number: 'SB-1', cycle_no: 1, draw_date: '2026-12-01', chit_value: 5000, branch_name: 'Main', ...over })

describe('Award Winners rounds', () => {
  it('only a winner with neither an invoice nor a voucher still needs a product', () => {
    expect(needsProductPick(w({}))).toBe(true)
    expect(needsProductPick(w({ voucher_code: 'V1' }))).toBe(false)
    expect(needsProductPick(w({ redemption_invoice_id: 'inv' }))).toBe(false)
  })
  it('groups by scheme round, newest draw first, counting pending / awarded / voucher winners', () => {
    const rounds = groupRounds([w({}), w({ voucher_code: 'V1' }), w({ redemption_invoice_id: 'i' }), w({ scheme_id: 's2', cycle_no: 3, draw_date: '2026-12-20' })])
    expect(rounds.map(r => r.key)).toEqual(['s2__3', 's1__1'])
    expect(rounds[1]).toMatchObject({ total: 3, pending: 1, awarded: 1, vouchers: 1 })
  })
  it('says why the page is empty: no draw yet, or every winner already holds a voucher / product', () => {
    expect(awardEmptyReason([])).toBe('no_draws')
    expect(awardEmptyReason(groupRounds([w({ voucher_code: 'V1' })]))).toBe('nothing_pending')
    expect(awardEmptyReason(groupRounds([w({})]))).toBeNull()
  })
  it('a voucher round is labelled as issued, not "All awarded"', () => {
    expect(roundBadge(groupRounds([w({ voucher_code: 'V1' })])[0])).toBe('Voucher issued')
    expect(roundBadge(groupRounds([w({ voucher_code: 'V1' }), w({ voucher_code: 'V2' })])[0])).toBe('2 vouchers issued')
    expect(roundBadge(groupRounds([w({ redemption_invoice_id: 'i' })])[0])).toBe('All awarded')
    expect(roundBadge(groupRounds([w({})])[0])).toBe('1 awaiting product')
  })
})
