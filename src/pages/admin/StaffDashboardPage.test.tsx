// P7: the staff dashboard asks the cloud for the chosen range / grouping, shows its figures, exports to Excel / PDF, and offers Edit only when allowed.
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import StaffDashboardPage from './StaffDashboardPage'

const fig = (o: Record<string, number | null> = {}) => ({ sales_amount: 0, invoices: 0, orders: 0, on_behalf_orders: 0, orders_amount: 0, members: 0, new_members: 0, collections: 0, collections_waiting: 0, achieved: 0, target: 0, achievement_pct: null, overdue: 0, ...o })
const report = (over: Record<string, unknown> = {}) => ({
  range: { preset: 'month', from_day: '2026-12-01', to_day: '2026-12-31', days: 31 }, group_by: 'staff', scope: 'all', can_edit: true,
  totals: { people: 2, ...fig({ sales_amount: 1100, invoices: 3, orders: 2, collections: 1000, collections_waiting: 300, achieved: 2100, target: 3000, achievement_pct: 70, overdue: 1 }) },
  staff: [
    { staff_id: 'a1', code: 'MAIN-01', name: 'Fake Officer One', status: 'active', branch_name: 'Colombo Main', region_name: 'West', level: 'field_officer', ...fig({ sales_amount: 800, invoices: 1, orders: 2, on_behalf_orders: 1, members: 2, new_members: 2, collections: 1000, collections_waiting: 300, achieved: 1800, target: 3000, achievement_pct: 60, overdue: 1 }) },
    { staff_id: 'a2', code: 'MAIN-02', name: 'Fake Officer Two', status: 'active', branch_name: 'Colombo Main', region_name: 'West', level: 'field_officer', ...fig({ sales_amount: 300, achieved: 300 }) },
  ],
  groups: [{ key: 'b1', name: 'Colombo Main', people: 2, ...fig({ sales_amount: 1100, achieved: 2100 }) }], ...over,
})
let api: { staffReport: { get: ReturnType<typeof vi.fn>; export: ReturnType<typeof vi.fn>; registrations: ReturnType<typeof vi.fn> }; appAccess: Record<string, unknown> }

beforeEach(() => {
  api = {
    staffReport: { registrations: vi.fn(async () => ({ success: true, data: { items: [{ id: 'g1', created_at: '2026-12-02T09:30:00.000Z', agent_name: 'Fake Agent Reg', agent_code: 'MAIN-01', branch_name: 'Colombo Main', customer_name: 'Fake Customer', phone_masked: '077****123', scheme_name: 'Gold', fee_amount: 1000, receipt_number: 'MF-00001', notes: 'Met at the market' }] } })), get: vi.fn(async () => ({ success: true, data: report() })), export: vi.fn(async () => ({ success: true, data: { filePath: 'C:/x/report.xlsx' } })) },
    appAccess: { staffEditGet: vi.fn(async () => ({ success: false, error: 'closed' })), staffEditSave: vi.fn() },
  }
  ;(window as unknown as { api: unknown }).api = api
})
afterEach(cleanup)

describe('Staff dashboard', () => {
  it('shows each person with sales, orders (incl. for customers), members, collections, target vs achieved and overdue', async () => {
    render(<StaffDashboardPage />)
    const row = within((await screen.findByText('Fake Officer One')).closest('tr') as HTMLElement)
    expect(row.getByText('Colombo Main')).toBeInTheDocument(); expect(row.getByText('Field Officer')).toBeInTheDocument()
    expect(row.getByText('800.00')).toBeInTheDocument(); expect(row.getByText(/1 for customers/)).toBeInTheDocument()
    expect(row.getByText(/\+300\.00 waiting/)).toBeInTheDocument(); expect(row.getByText('60')).toBeInTheDocument()
    expect(api.staffReport.get).toHaveBeenCalledWith({ range: 'month', group_by: 'staff' })
    expect(screen.getByText('Rs 1,100.00')).toBeInTheDocument()
  })

  it('M7: shows Smart Buy sign-ups and fees, and the registrations with the agent\'s meeting notes; a failure to load them does not hide the report', async () => {
    api.staffReport.get.mockResolvedValue({ success: true, data: report({ totals: { people: 2, ...fig({ sales_amount: 1100 }), sb_registered: 2, sb_fees: 2000 }, staff: [{ staff_id: 'a1', code: 'MAIN-01', name: 'Fake Officer One', status: 'active', branch_name: 'Colombo Main', region_name: 'West', level: 'field_officer', ...fig({ sales_amount: 800 }), sb_registered: 2, sb_fees: 2000 }] }) })
    render(<StaffDashboardPage />)
    const regs = within(await screen.findByRole('table', { name: 'Smart Buy registrations' }))
    expect(regs.getByText('Fake Customer')).toBeInTheDocument(); expect(regs.getByText('Met at the market')).toBeInTheDocument(); expect(regs.getByText('MF-00001')).toBeInTheDocument()
    expect(screen.getByText('Smart Buy sign-ups')).toBeInTheDocument(); expect(screen.getByText('First payments Rs 2,000.00')).toBeInTheDocument()
    expect(api.staffReport.registrations).toHaveBeenCalledWith({ range: 'month', group_by: 'staff' })
    cleanup()
    api.staffReport.registrations.mockRejectedValue(new Error('older cloud'))
    render(<StaffDashboardPage />)
    expect(await screen.findByText('Fake Officer One')).toBeInTheDocument()
    expect(await screen.findByText('No Smart Buy registrations in this period')).toBeInTheDocument()
  })

  it('switching the range or grouping asks the cloud again with those choices; a custom range sends its dates', async () => {
    render(<StaffDashboardPage />)
    await screen.findByText('Fake Officer One')
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    await waitFor(() => expect(api.staffReport.get).toHaveBeenLastCalledWith({ range: 'today', group_by: 'staff' }))
    fireEvent.click(screen.getByRole('button', { name: 'This week' }))
    await waitFor(() => expect(api.staffReport.get).toHaveBeenLastCalledWith({ range: 'week', group_by: 'staff' }))
    api.staffReport.get.mockResolvedValue({ success: true, data: report({ group_by: 'branch' }) })
    fireEvent.change(screen.getByLabelText('Group by'), { target: { value: 'branch' } })
    await waitFor(() => expect(api.staffReport.get).toHaveBeenLastCalledWith({ range: 'week', group_by: 'branch' }))
    expect(await screen.findByRole('table', { name: 'By branch' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }))
    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2026-12-10' } })
    await waitFor(() => expect(api.staffReport.get).toHaveBeenLastCalledWith({ range: 'custom', group_by: 'branch', from: '2026-12-01', to: '2026-12-10' }))
  })

  it('exports with the same range and grouping, in the format chosen', async () => {
    render(<StaffDashboardPage />)
    await screen.findByText('Fake Officer One')
    fireEvent.click(screen.getByRole('button', { name: /Excel/ }))
    await waitFor(() => expect(api.staffReport.export).toHaveBeenCalledWith({ range: 'month', group_by: 'staff', format: 'xlsx' }))
    fireEvent.click(screen.getByRole('button', { name: /PDF/ }))
    await waitFor(() => expect(api.staffReport.export).toHaveBeenLastCalledWith({ range: 'month', group_by: 'staff', format: 'pdf' }))
  })

  it('search narrows the list; Edit is offered only when the caller may edit staff', async () => {
    render(<StaffDashboardPage />)
    await screen.findByText('Fake Officer One')
    fireEvent.change(screen.getByLabelText('Search staff'), { target: { value: 'two' } })
    expect(screen.queryByText('Fake Officer One')).toBeNull(); expect(screen.getByText('Fake Officer Two')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1)
    cleanup()
    api.staffReport.get.mockResolvedValue({ success: true, data: report({ can_edit: false }) })
    render(<StaffDashboardPage />)
    await screen.findByText('Fake Officer One')
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  })

  it('shows the server\'s message when the report cannot be read', async () => {
    api.staffReport.get.mockResolvedValue({ success: false, error: 'You do not have permission to view the staff dashboard' })
    render(<StaffDashboardPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent(/permission/)
  })
})
