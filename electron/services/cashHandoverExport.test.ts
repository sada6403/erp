import { describe, expect, it } from 'vitest'
import { agentsTable, buildCashHtml, buildCashWorkbook, collectionsTable, handoversTable, type CashReportData } from './cashHandoverExport'

const rep: CashReportData = {
  range: { from: '2026-12-01', to: '2026-12-07' },
  agents: [{ agent_id: 'a1', agent_name: 'Agent <One>', agent_code: 'A01', branch_id: 'b1', branch_name: 'Main', collected: 1500, sb: 1000, cod: 500, handed_over: 1000, outstanding: 500, collections_count: 2, handovers_count: 1 }],
  collections: [
    { agent_id: 'a1', source: 'sb', source_id: 'c1', customer_name: 'Cust One', reference: 'R-1', amount: 1000, collected_at: '2026-12-02T04:00:00Z', handover_id: 'h1', handover_status: 'accepted' },
    { agent_id: 'a1', source: 'cod', source_id: 'o1', customer_name: 'Cust Two', reference: 'ON-9', amount: 500, collected_at: '2026-12-03T05:00:00Z', handover_id: null, handover_status: 'not_handed_over' },
  ],
  handovers: [{ id: 'h1', agent_id: 'a1', agent_name: 'Agent <One>', agent_code: 'A01', branch_name: 'Main', amount: 1000, sb_amount: 1000, cod_amount: 0, items_count: 1, status: 'accepted', requested_at: '2026-12-02T08:00:00Z', decided_at: '2026-12-02T09:00:00Z', decided_by_name: 'Mgr', voucher_no: 'HV-202612-0001', reject_reason: null }],
  totals: { collected: 1500, sb: 1000, cod: 500, handed_over: 1000, outstanding: 500 },
}

describe('cash handover export', () => {
  it('links each collection to its handover voucher and acceptance time', () => {
    const t = collectionsTable(rep)
    expect(t.rows[0][6]).toBe('Handed over')
    expect(t.rows[0][7]).toBe('2026-12-02 09:00')
    expect(t.rows[0][8]).toBe('HV-202612-0001')
    expect(t.rows[1][6]).toBe('Not handed over')
  })
  it('totals match the cloud totals', () => {
    expect(agentsTable(rep).total?.[4]).toBe(1500)
    expect(handoversTable(rep).rows).toHaveLength(1)
  })
  it('escapes HTML and builds a workbook', () => {
    expect(buildCashHtml(rep)).toContain('Agent &lt;One&gt;')
    expect(buildCashWorkbook(rep).length).toBeGreaterThan(500)
  })
})
