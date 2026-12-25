// P6c: reading the staff spreadsheet. FAKE people only (same shape as the real sheet: blank separator rows, "No" restarting per branch).
import { describe, expect, it } from 'vitest'
import { parseMoney, parseStaffSheet } from './staffSheet'

const HEAD = ['No', 'Join Date', 'Name', 'Region', 'Branch', 'Position', 'Address', 'NIC No', 'Mobile No', 'Bank', 'Bank Branch', 'Account No', 'Basic Salary', 'Total Sales Amount', 'Target', 'T.Completion', 'Allowances', 'Traveling', 'Car Tender', 'Total Salary']
const row = (no: number, name: string, branch: string, pos: string, nic: string, mob: string, basic = 'Rs. 50,000.00', total = 'Rs.100,000.00') =>
  [no, '01.12.2026', name, 'North', branch, pos, '1 Fake Lane, Town', nic, mob, 'Com.Bank', 'Town', '8000000001', basic, '', '', '', 'Rs.50,000.00', '', '', total]
const blank = Array(20).fill('')

describe('parseStaffSheet', () => {
  const display = [HEAD, row(1, 'A. Fake One', 'Jaffna', 'Manager', '199012345678', '+94771230001'), row(2, 'B. Fake Two', 'Jaffna', 'Field Officer', '911234567V', '+94771230002', 'Rs. 30,000.00', 'Rs.45,000.00'), blank, blank,
    row(1, 'C. Fake Three', 'Manipay', 'Manager', '198012345678', '+94771230003')]

  it('ignores blank separator rows and "No" restarting per branch; keeps the Excel line number', () => {
    const p = parseStaffSheet(display)
    expect(p.usedHeader).toBe(true)
    expect(p.blankRows).toBe(2)
    expect(p.rows.map(r => [r.row, r.no, r.name, r.branch, r.position])).toEqual([[2, 1, 'A. Fake One', 'Jaffna', 'Manager'], [3, 2, 'B. Fake Two', 'Jaffna', 'Field Officer'], [6, 1, 'C. Fake Three', 'Manipay', 'Manager']])
    expect(p.rows[0]).toMatchObject({ nic: '199012345678', mobile: '+94771230001', join_date: '01.12.2026', region: 'North' })
  })

  it('pay, bank and address go to the pay record only, never into the rows sent to the cloud', () => {
    const p = parseStaffSheet(display)
    expect(Object.keys(p.rows[0]).sort()).toEqual(['branch', 'join_date', 'mobile', 'name', 'nic', 'no', 'position', 'region', 'row'])
    expect(JSON.stringify(p.rows)).not.toMatch(/8000000001|50,000|Com\.Bank|Fake Lane/)
    expect(p.pay.get(2)).toMatchObject({ basic_salary: 50000, total_salary: 100000, allowances: 50000, traveling: null, bank: 'Com.Bank', account_no: '8000000001', address: '1 Fake Lane, Town' })
    expect(p.pay.get(3)?.basic_salary).toBe(30000)
    expect(p.pay.get(3)?.target).toBeNull()
  })

  it('a NIC / mobile / account stored as a number in Excel keeps all its digits (raw value, not the E+ display)', () => {
    const shown = [HEAD, row(1, 'D. Fake Four', 'Jaffna', 'Field Officer', '2.00612E+11', '7.7123E+08')]
    const raw = [HEAD, row(1, 'D. Fake Four', 'Jaffna', 'Field Officer', 200612345678 as unknown as string, 771230004 as unknown as string)]
    const p = parseStaffSheet(shown, raw)
    expect(p.rows[0].nic).toBe('200612345678')
    expect(p.rows[0].mobile).toBe('771230004')
  })

  it('works without a header row (the 20 columns in the agreed order) and says when there is nothing to import', () => {
    expect(parseStaffSheet(display.slice(1)).rows.length).toBe(3)
    const none = parseStaffSheet([HEAD, blank])
    expect(none.rows).toEqual([])
    expect(none.problems.join(' ')).toMatch(/No staff rows/)
  })

  it('money: Rs. and thousands separators are understood', () => {
    expect(parseMoney('Rs. 50,000.00')).toBe(50000)
    expect(parseMoney('Rs.100,000.00')).toBe(100000)
    expect(parseMoney('')).toBeNull()
    expect(parseMoney('n/a')).toBeNull()
  })
})
