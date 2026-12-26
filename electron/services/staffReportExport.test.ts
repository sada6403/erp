// P7: the Excel workbook and the PDF page carry exactly the figures the cloud sent, and nothing else (no pay, bank or NIC data exists in a report).
import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { buildReportHtml, buildWorkbook, groupTable, rangeLabel, staffTable, type Figures, type StaffReportData } from './staffReportExport'

const fig = (o: Partial<Figures> = {}): Figures => ({ sales_amount: 0, invoices: 0, orders: 0, on_behalf_orders: 0, orders_amount: 0, members: 0, new_members: 0, collections: 0, collections_waiting: 0, achieved: 0, target: 0, achievement_pct: null, overdue: 0, ...o })
const report = (group: 'staff' | 'branch' = 'branch'): StaffReportData => ({
  range: { preset: 'custom', from_day: '2026-12-01', to_day: '2026-12-10', days: 10 }, group_by: group, scope: 'all',
  totals: { people: 2, ...fig({ sales_amount: 1100.5, invoices: 3, orders: 2, on_behalf_orders: 1, collections: 1000, achieved: 2100.5, target: 3000, achievement_pct: 70.02, overdue: 1, members: 2 }) },
  staff: [
    { staff_id: 'a', code: 'MAIN-01', name: 'Test <Officer> & Co', status: 'active', branch_name: 'Main', region_name: 'North', level: 'field_officer', ...fig({ sales_amount: 800.5, invoices: 2, orders: 2, on_behalf_orders: 1, collections: 1000, achieved: 1800.5, target: 3000, achievement_pct: 60.02, overdue: 1, members: 2, sb_registered: 3, sb_fees: 3000 }) },
    { staff_id: 'b', code: null, name: 'Test Two', status: 'inactive', branch_name: null, region_name: null, level: null, ...fig({ sales_amount: 300, invoices: 1, achieved: 300 }) },
  ],
  groups: [{ key: 'br1', name: 'Main', people: 1, ...fig({ sales_amount: 800.5, achieved: 1800.5 }) }, { key: '', name: 'No branch', people: 1, ...fig({ sales_amount: 300, achieved: 300 }) }],
})

describe('staff report export', () => {
  it('the workbook has a summary, a by-branch sheet and a staff sheet whose cells are the cloud figures with a totals row', () => {
    const wb = XLSX.read(buildWorkbook(report(), new Date('2026-12-25T10:00:00Z')), { type: 'buffer' })
    expect(wb.SheetNames).toEqual(['Summary', 'By Branch', 'Staff'])
    const staff = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets.Staff, { header: 1 })
    expect(staff[0]).toContain('Sales (Rs)')
    expect(staff[1]).toEqual(['MAIN-01', 'Test <Officer> & Co', 'active', 'Main', 'North', 'Field Officer', 800.5, 2, 2, 1, 0, 2, 0, 3, 3000, 1000, 0, 1800.5, 3000, 60.02, 1])
    expect(staff[2][0]).toBe(''); expect(staff[2][5]).toBe('') // people with no code / level stay blank, not "null"
    expect(staff[3]).toEqual(expect.arrayContaining(['Total (2)', 1100.5, 2100.5]))
    const groups = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['By Branch'], { header: 1 })
    expect(groups[1].slice(0, 3)).toEqual(['Main', 1, 800.5]); expect(groups[2][0]).toBe('No branch')
    const summary = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets.Summary, { header: 1 }).flat()
    expect(summary).toContain('Custom range: 2026-12-01 to 2026-12-10'); expect(summary).toContain(1100.5)
  })

  it('M7: Smart Buy registered / fees columns, and a registrations sheet and page section with the meeting notes (escaped), only when there are any', () => {
    const regs = [{ created_at: '2026-12-02T09:30:00.000Z', agent_name: 'Test <Officer>', agent_code: 'MAIN-01', branch_name: 'Main', customer_name: 'Fake Customer', phone_masked: '077****123', scheme_name: 'Gold', fee_amount: 1000, receipt_number: 'MF-00001', notes: 'Met at the market & wants monthly' }]
    const wb = XLSX.read(buildWorkbook(report(), new Date('2026-12-25T10:00:00Z'), regs), { type: 'buffer' })
    expect(wb.SheetNames).toEqual(['Summary', 'By Branch', 'Staff', 'Smart Buy registrations'])
    const sheet = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['Smart Buy registrations'], { header: 1 })
    expect(sheet[0]).toEqual(['Date', 'Agent', 'Branch', 'Customer', 'Mobile', 'Scheme', 'First payment (Rs)', 'Receipt', 'Meeting notes'])
    expect(sheet[1]).toEqual(['2026-12-02 09:30', 'Test <Officer> (MAIN-01)', 'Main', 'Fake Customer', '077****123', 'Gold', 1000, 'MF-00001', 'Met at the market & wants monthly'])
    expect(sheet[2]).toEqual(expect.arrayContaining(['Total (1)', 1000]))
    const head = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets.Staff, { header: 1 })[0]
    expect(head).toEqual(expect.arrayContaining(['Smart Buy registered', 'Membership fees (Rs)']))
    const html = buildReportHtml(report(), new Date('2026-12-25T10:00:00Z'), regs)
    expect(html).toContain('Smart Buy customers registered'); expect(html).toContain('Met at the market &amp; wants monthly'); expect(html).not.toContain('<Officer>')
    expect(buildReportHtml(report())).not.toContain('Smart Buy customers registered')
  })

  it('grouped by staff there is no group sheet', () => {
    const wb = XLSX.read(buildWorkbook(report('staff')), { type: 'buffer' })
    expect(wb.SheetNames).toEqual(['Summary', 'Staff'])
    expect(groupTable(report('staff'))).toBeNull()
  })

  it('the PDF page shows the same numbers, escapes names, and has no pay or NIC words', () => {
    const html = buildReportHtml(report(), new Date('2026-12-25T10:00:00Z'))
    expect(html).toContain('Test &lt;Officer&gt; &amp; Co'); expect(html).not.toContain('<Officer>')
    expect(html).toContain('1,100.50'); expect(html).toContain('2,100.50 / 3,000.00 (70.02%)')
    expect(html).toContain('By branch'); expect(html).toContain('No branch')
    expect(html).toMatch(/size: A4 landscape/)
    expect(html).not.toMatch(/salary|account|NIC|bank/i)
    // counts are not shown as money
    expect(staffTable(report()).rows[0].slice(6, 9)).toEqual([800.5, 2, 2])
  })

  it('labels the range', () => {
    expect(rangeLabel({ preset: 'today', from_day: '2026-12-25', to_day: '2026-12-25', days: 1 })).toBe('Today: 2026-12-25')
    expect(rangeLabel({ preset: 'week', from_day: '2026-12-21', to_day: '2026-12-27', days: 7 })).toBe('This week: 2026-12-21 to 2026-12-27')
  })
})
