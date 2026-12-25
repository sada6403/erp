// App Access (P6a): one row per person with app roles, sales-team level, reports-to, branch and last login;
// a warning for app accounts whose agent is no longer active; invite / reset / disable / level from the row.
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AppAccessPage from './AppAccessPage'

const app = (over: Record<string, unknown> = {}) => ({
  user_id: 'u1', status: 'active', must_change_password: false, last_login_at: '2026-12-20T05:00:00.000Z',
  last_dispatch_status: null, last_dispatch_at: null, pending_reset_request_id: null, member_no: null, ...over,
})
const base = { valid_phone: true, orphan: false, warning: null, position_known: true, branch_id: 'b1', branch_name: 'Main Branch' }
const rows = [
  { ...base, key: 'agent:a1', kind: 'agent', agent_id: 'a1', name: 'Ruwan Perera', phone: '0771234567', code: 'AG1', roles: ['agent', 'manager'],
    position: { staff_id: 'a1', level: 'regional_manager', reports_to: 'd1', reports_to_name: 'Dee Director' }, app: app() },
  { ...base, key: 'agent:a2', kind: 'agent', agent_id: 'a2', name: 'Selvi Kumar', phone: '0712223344', code: 'AG2', roles: [],
    position: null, app: null },
  { ...base, key: 'user:u9', kind: 'agent', agent_id: 'a9', name: 'Old Agent', phone: '0779990000', code: 'AG9', roles: ['agent'], orphan: true,
    valid_phone: false, warning: 'This person has an app account but their agent record is deactivated.',
    position: null, app: app({ user_id: 'u9', last_login_at: null }) },
  { ...base, key: 'customer:c1', kind: 'smartbuy', customer_id: 'c1', name: 'Member One', phone: '0765556677', code: null, roles: ['customer', 'smartbuy'],
    position: null, app: app({ user_id: 'u3' }) },
]
const hierarchy = {
  items: [
    { id: 'x', staff_id: 'd1', name: 'Dee Director', code: null, level: 'director', reports_to: null, reports_to_name: null },
    { id: 'y', staff_id: 'a1', name: 'Ruwan Perera', code: 'AG1', level: 'regional_manager', reports_to: 'd1', reports_to_name: 'Dee Director' },
  ],
  agents: [{ id: 'a1', code: 'AG1', name: 'Ruwan Perera' }, { id: 'a2', code: 'AG2', name: 'Selvi Kumar' }],
  levels: [{ key: 'director', rank: 1 }, { key: 'regional_manager', rank: 5 }, { key: 'field_officer', rank: 7 }],
}
const featureGrid = {
  catalog: [
    { group: 'agent', features: [{ feature: 'commission', enabled: true }, { feature: 'visits', enabled: false }] },
    { group: 'customer', features: [{ feature: 'wallet_checkout', enabled: true }] },
  ],
  overrides: [],
}
const personView = { user_id: 'u1', name: 'Ruwan Perera', roles: ['agent'], features: [
  { feature: 'commission', group: 'agent', role_off: false, person_off: false, effective: true },
  { feature: 'visits', group: 'agent', role_off: true, person_off: false, effective: false },
] }
const importPreview = {
  batch_id: 'imp-1', file_name: 'staff.xlsx', blank_rows: 2, notes: [], counts: { ok: 1, duplicate: 1, error: 0 },
  rows: [
    { row: 2, status: 'ok', problems: [], warnings: [], name: 'A. Fake One', mobile: '0771230001', branch_name: 'Jaffna', region_name: 'North', position: 'Manager', level: 'branch_manager', kind: 'field', reports_to_name: null },
    { row: 3, status: 'duplicate', problems: ['An app account already uses this mobile number'], warnings: [], name: 'B. Fake Two', mobile: '0771230002', branch_name: 'Jaffna', region_name: 'North', position: 'Field Officer', level: 'field_officer', kind: 'field', reports_to_name: 'A. Fake One' },
  ],
}
let api: any

beforeEach(() => {
  api = {
    appAccess: {
      list: vi.fn(async () => ({ success: true, data: { rows, total: rows.length, branches: [{ id: 'b1', name: 'Main Branch' }], hierarchy } })),
      resetRequests: vi.fn(async () => ({ success: true, data: [] })),
      setStatus: vi.fn(async () => ({ success: true })),
      invite: vi.fn(async () => ({ success: true, data: [] })),
      memberNicStatus: vi.fn(async () => ({ success: true, data: { on_file: false, entered_by_admin: false } })),
      featuresGet: vi.fn(async (userId?: string) => ({ success: true, data: userId ? personView : featureGrid })),
      featuresSetRole: vi.fn(async () => ({ success: true, data: {} })),
      featuresSetUser: vi.fn(async () => ({ success: true, data: {} })),
      staffImportPick: vi.fn(async () => ({ success: true, data: importPreview })),
      staffImportCommit: vi.fn(async () => ({ success: true, data: { created: 1, results: [{ row: 2, ok: true, agent_id: 'new1', code: 'JAF-01', level: 'branch_manager' }, { row: 3, ok: false, skipped_reason: 'DUPLICATE' }] } })),
      staffImportDiscard: vi.fn(async () => ({ success: true })),
      addOfficeStaff: vi.fn(async () => ({ success: true, data: { agent_id: 'o1', code: 'HQ-01' } })),
      sendStaffLogins: vi.fn(async () => ({ success: true, data: { counts: { sent: 1, already_sent: 1 } } })),
    },
    salesTeam: { assign: vi.fn(async () => ({ success: true, data: {} })) },
  }
  window.api = api
  window.confirm = vi.fn(() => true)
})
afterEach(cleanup)

const rowOf = async (name: string) => within((await screen.findByText(name)).closest('tr') as HTMLElement)

describe('App Access: unified people table', () => {
  it('shows app roles, level, reports-to, branch and last login on each person', async () => {
    render(<AppAccessPage />)
    const r = await rowOf('Ruwan Perera')
    expect(r.getAllByText('Agent')).toHaveLength(2) // the Type column and the app role chip
    expect(r.getByText('Manager')).toBeInTheDocument()
    expect(r.getByText('Regional Manager')).toBeInTheDocument()
    expect(r.getByText('Dee Director')).toBeInTheDocument()
    expect(r.getByText('Main Branch')).toBeInTheDocument()
    expect(r.queryByText(/No longer an active agent/)).toBeNull()
    const s = await rowOf('Selvi Kumar')
    expect(s.getByText('Not on the team')).toBeInTheDocument()
  })

  it('shows "Unknown" for the level when the hierarchy could not be read', async () => {
    api.appAccess.list.mockResolvedValue({ success: true, data: { rows: [{ ...rows[1], position_known: false }], total: 1, branches: [], hierarchy: null } })
    render(<AppAccessPage />)
    const r = await rowOf('Selvi Kumar')
    expect(r.getByText('Unknown')).toBeInTheDocument()
    expect(r.queryByRole('button', { name: /Add to team|^Level$/ })).toBeNull() // cannot assign without the hierarchy
  })

  it('warns on an app account whose agent is no longer active, and offers only disable (no invite / level)', async () => {
    render(<AppAccessPage />)
    const r = await rowOf('Old Agent')
    expect(r.getByText(/No longer an active agent/)).toBeInTheDocument()
    expect(r.queryByRole('button', { name: /Invite|Reset password/ })).toBeNull()
    expect(r.queryByRole('button', { name: /Add to team|^Level$/ })).toBeNull()
    fireEvent.click(r.getByRole('button', { name: 'Disable' }))
    await waitFor(() => expect(api.appAccess.setStatus).toHaveBeenCalledWith('u9', 'disabled'))
  })

  it('"Needs attention" asks the server for warned rows only', async () => {
    render(<AppAccessPage />)
    await screen.findByText('Old Agent')
    fireEvent.click(screen.getByLabelText(/Needs attention/))
    await waitFor(() => expect(api.appAccess.list).toHaveBeenLastCalledWith(expect.objectContaining({ needsAttention: true })))
  })

  it('an invited person gets "Reset password"; a person with no account gets "Invite"', async () => {
    render(<AppAccessPage />)
    expect((await rowOf('Ruwan Perera')).getByRole('button', { name: 'Reset password' })).toBeEnabled()
    expect((await rowOf('Selvi Kumar')).getByRole('button', { name: 'Invite' })).toBeEnabled()
  })

  it('assigns a level and boss from the row through the existing sales-team call', async () => {
    render(<AppAccessPage />)
    const s = await rowOf('Selvi Kumar')
    fireEvent.click(s.getByRole('button', { name: 'Add to team' }))
    await screen.findByText('Add person to the sales team')
    const modal = within(document.body)
    const selects = document.querySelectorAll('select')
    // person is fixed to this row; choose level then boss
    const person = selects[selects.length - 3] as HTMLSelectElement
    expect(person.value).toBe('a2')
    expect(person.disabled).toBe(true)
    fireEvent.change(selects[selects.length - 2], { target: { value: 'regional_manager' } })
    fireEvent.change(document.querySelectorAll('select')[selects.length - 1], { target: { value: 'd1' } })
    fireEvent.click(modal.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.salesTeam.assign).toHaveBeenCalledWith({ staff_id: 'a2', level_key: 'regional_manager', reports_to_staff_id: 'd1' }))
  })

  it('moving someone already on the team starts from their current level and boss', async () => {
    render(<AppAccessPage />)
    fireEvent.click((await rowOf('Ruwan Perera')).getByRole('button', { name: 'Level' }))
    await screen.findByText('Move person')
    const selects = document.querySelectorAll('select')
    expect((selects[selects.length - 2] as HTMLSelectElement).value).toBe('regional_manager')
    expect((selects[selects.length - 1] as HTMLSelectElement).value).toBe('d1')
  })

  it('Features tab: the role x feature grid shows what is off, and switching one off asks first and saves it', async () => {
    render(<AppAccessPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Features' }))
    const visits = await screen.findByRole('switch', { name: 'Agent: Field visits' })
    expect(visits).not.toBeChecked() // off
    const commission = screen.getByRole('switch', { name: 'Agent: Commission / earnings' })
    expect(commission).toBeChecked()
    fireEvent.click(commission)
    await waitFor(() => expect(api.appAccess.featuresSetRole).toHaveBeenCalledWith({ role: 'agent', feature: 'commission', enabled: false }))
    expect(window.confirm).toHaveBeenCalled()
    fireEvent.click(visits) // back on: no scary confirm needed, saved as enabled
    await waitFor(() => expect(api.appAccess.featuresSetRole).toHaveBeenCalledWith({ role: 'agent', feature: 'visits', enabled: true }))
  })

  it('per-person override: a role-off feature is shown but locked; restricting another one saves restricted=true', async () => {
    render(<AppAccessPage />)
    fireEvent.click((await rowOf('Ruwan Perera')).getByRole('button', { name: 'Features' }))
    await waitFor(() => expect(api.appAccess.featuresGet).toHaveBeenCalledWith('u1'))
    const locked = await screen.findByRole('switch', { name: 'Ruwan Perera: Field visits' })
    expect(locked).toBeDisabled() // the role switched it off: this dialog cannot turn it on
    const sw = screen.getByRole('switch', { name: 'Ruwan Perera: Commission / earnings' })
    fireEvent.click(sw)
    await waitFor(() => expect(api.appAccess.featuresSetUser).toHaveBeenCalledWith({ user_id: 'u1', feature: 'commission', restricted: true }))
  })

  it('a person with no app account has no Features button (nothing to switch)', async () => {
    render(<AppAccessPage />)
    expect((await rowOf('Selvi Kumar')).queryByRole('button', { name: 'Features' })).toBeNull()
  })

  it('Import staff: upload -> preview with duplicates flagged -> confirm -> created, then "Send login to all" texts only the created people', async () => {
    render(<AppAccessPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Import staff' }))
    fireEvent.click(await screen.findByRole('button', { name: /Choose spreadsheet/ }))
    expect(await screen.findByText(/1 ready/)).toBeInTheDocument()
    expect(screen.getByText('An app account already uses this mobile number')).toBeInTheDocument()
    expect(screen.getByText('Duplicate')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/8000000001|50,000|Com\.Bank/) // pay never reaches this window
    fireEvent.click(screen.getByRole('button', { name: /Create 1 staff/ }))
    await waitFor(() => expect(api.appAccess.staffImportCommit).toHaveBeenCalledWith('imp-1'))
    fireEvent.click(await screen.findByRole('button', { name: /Send login to all \(1\)/ }))
    await waitFor(() => expect(api.appAccess.sendStaffLogins).toHaveBeenCalledWith({ agent_ids: ['new1'] }))
    expect(await screen.findByText('Login sent')).toBeInTheDocument()
    expect(screen.getByText(/Already sent/)).toBeInTheDocument()
  })

  it('a branch admin (app_users_manage) sees the people of their branch with invite / disable / level, but no Features grid, no Import and no per-person Features without that permission', async () => {
    api.appAccess.list.mockResolvedValue({ success: true, data: { rows, total: rows.length, branches: [{ id: 'b1', name: 'Main Branch' }], hierarchy, scope: { global: false, users: true, features: false, branch_id: 'b1' } } })
    render(<AppAccessPage />)
    const r = await rowOf('Ruwan Perera')
    expect(r.getByRole('button', { name: 'Reset password' })).toBeInTheDocument()
    expect(r.queryByRole('button', { name: 'Features' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Features' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Import staff' })).toBeNull()
    expect(screen.getByRole('button', { name: /Password reset requests/ })).toBeInTheDocument()
  })

  it('a branch admin with only app_features_manage can switch features for a person but cannot invite or change levels', async () => {
    api.appAccess.list.mockResolvedValue({ success: true, data: { rows, total: rows.length, branches: [], hierarchy, scope: { global: false, users: false, features: true, branch_id: 'b1' } } })
    render(<AppAccessPage />)
    const r = await rowOf('Ruwan Perera')
    expect(r.getByRole('button', { name: 'Features' })).toBeInTheDocument()
    expect(r.queryByRole('button', { name: /Reset password|Invite|Level|Disable/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Password reset requests/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Send login by SMS/ })).toBeNull()
  })
})
