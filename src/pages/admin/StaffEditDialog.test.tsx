// P6c addition: the staff edit form sends only what changed, keeps pay on this POS, and limits a branch admin.
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import StaffEditDialog from './StaffEditDialog'

const data = (over: Record<string, unknown> = {}) => ({
  agent: { id: 'a1', code: 'MAIN-01', name: 'Fake Officer', phone: '0771230001', branch_id: 'b1', region_id: 'r1' }, level: 'field_officer', reports_to: 'm1',
  pay: { bank: 'Fake Bank', basic_salary: 50000, account_no: '8000000001' },
  bosses: [{ id: 'm1', name: 'Fake Manager', code: 'MAIN-00' }, { id: 'm2', name: 'Other Manager', code: null }],
  branches: [{ id: 'b1', name: 'Colombo Main' }, { id: 'b2', name: 'Kandy' }], regions: [{ id: 'r1', name: 'West' }, { id: 'r2', name: 'North' }],
  can: { branch: true, level: true, level_field_officer_only: false, pay: true }, ...over,
})
let api: { appAccess: { staffEditGet: ReturnType<typeof vi.fn>; staffEditSave: ReturnType<typeof vi.fn> } }
beforeEach(() => {
  api = { appAccess: { staffEditGet: vi.fn(async () => ({ success: true, data: data() })), staffEditSave: vi.fn(async () => ({ success: true, data: { changed: ['name'], pay_changed: 0 } })) } }
  ;(window as unknown as { api: unknown }).api = api
})
afterEach(cleanup)

describe('Staff edit dialog', () => {
  it('sends only the changed fields, and pay fields only when they changed', async () => {
    const onSaved = vi.fn()
    render(<StaffEditDialog agentId="a1" onClose={() => {}} onSaved={onSaved} />)
    await screen.findByDisplayValue('Fake Officer')
    fireEvent.change(screen.getByLabelText('Staff name'), { target: { value: 'Fake Officer Renamed' } })
    fireEvent.change(screen.getByLabelText('Staff region'), { target: { value: 'r2' } })
    fireEvent.click(screen.getByRole('button', { name: /pay, bank and target/ }))
    expect(screen.getByLabelText('Bank')).toHaveValue('Fake Bank')
    fireEvent.change(screen.getByLabelText('Basic salary'), { target: { value: '55000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.appAccess.staffEditSave).toHaveBeenCalledTimes(1))
    expect(api.appAccess.staffEditSave).toHaveBeenCalledWith({ agent_id: 'a1', name: 'Fake Officer Renamed', region_id: 'r2', pay: { basic_salary: '55000' } })
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
  })

  it('a branch admin cannot change the branch and can only pick the Field Officer level', async () => {
    api.appAccess.staffEditGet.mockResolvedValue({ success: true, data: data({ can: { branch: false, level: false, level_field_officer_only: true, pay: false }, pay: null, branches: [{ id: 'b1', name: 'Colombo Main' }] }) })
    render(<StaffDashboardLess />)
    const lvl = await screen.findByLabelText('Staff level') as HTMLSelectElement
    expect(screen.getByLabelText('Staff branch')).toBeDisabled()
    expect(Array.from(lvl.options).map(o => o.value)).toEqual(['field_officer'])
  })

  it('a branch admin sees no pay section and never sends pay', async () => {
    api.appAccess.staffEditGet.mockResolvedValue({ success: true, data: data({ can: { branch: false, level: false, level_field_officer_only: true, pay: false }, pay: null, branches: [{ id: 'b1', name: 'Colombo Main' }] }) })
    render(<StaffDashboardLess />)
    await screen.findByDisplayValue('Fake Officer')
    expect(screen.queryByRole('button', { name: /pay, bank and target/ })).toBeNull()
    expect(screen.queryByLabelText('Basic salary')).toBeNull()
    fireEvent.change(screen.getByLabelText('Staff name'), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.appAccess.staffEditSave).toHaveBeenCalledWith({ agent_id: 'a1', name: 'Renamed' }))
  })

  it('shows the reason when the record cannot be opened or saved', async () => {
    api.appAccess.staffEditSave.mockResolvedValue({ success: false, error: 'This mobile number is already used by someone else' })
    render(<StaffEditDialog agentId="a1" onClose={() => {}} onSaved={() => {}} />)
    await screen.findByDisplayValue('Fake Officer')
    fireEvent.change(screen.getByLabelText('Staff mobile'), { target: { value: '0771230002' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/already used/)
  })
})
const StaffDashboardLess = () => <StaffEditDialog agentId="a1" onClose={() => {}} onSaved={() => {}} />
