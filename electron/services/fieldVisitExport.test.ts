import { describe, expect, it } from 'vitest'
import { buildVisitHtml, buildVisitWorkbook, visitsTable, type VisitReportData } from './fieldVisitExport'

const rep: VisitReportData = {
  range: { from_day: '2026-12-01', to_day: '2026-12-07' }, total: 2,
  items: [
    { id: '1', staff_id: 'a', staff_name: 'Agent <A>', staff_code: 'A01', branch_name: 'Main', customer_name: null, prospect_name: 'Shop One', prospect_phone: '0770000000', visited_at: '2026-12-02T04:30:00Z', outcome: 'purchased', reason: null, follow_up_at: null, notes: 'ok', address: '12 Temple Road', lat: 7.29, lng: 80.63, accuracy_m: 12, gps_missing: false },
    { id: '2', staff_id: 'a', staff_name: 'Agent <A>', staff_code: 'A01', branch_name: 'Main', customer_name: 'Cust', prospect_name: null, prospect_phone: null, visited_at: '2026-12-03T04:30:00Z', outcome: 'not_at_home', reason: null, follow_up_at: null, notes: null, address: null, lat: null, lng: null, accuracy_m: null, gps_missing: true },
  ],
}
describe('field visit export', () => {
  it('lists address and location per visit', () => {
    const t = visitsTable(rep)
    expect(t.rows[0].slice(4, 11)).toEqual(['Shop One', '0770000000', 'Purchased', '12 Temple Road', 7.29, 80.63, 12])
    expect(t.rows[1][4]).toBe('Cust')
    expect(t.rows[1][8]).toBe('')
  })
  it('escapes HTML and builds a workbook', () => {
    expect(buildVisitHtml(rep)).toContain('Agent &lt;A&gt;')
    expect(buildVisitWorkbook(rep).length).toBeGreaterThan(500)
  })
})
