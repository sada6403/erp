// Sales Team: the targets table, and the weekly / monthly collections tab with its activity log.
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SalesTeamPage from './SalesTeamPage'

const figures = (over: Record<string, number> = {}) => ({ confirmed: 0, confirmed_count: 0, waiting: 0, waiting_count: 0, rejected_count: 0, new_members: 0, visits: 0, deliveries: 0, ...over })
const agent = (id: string, name: string, week: Record<string, number>, month: Record<string, number>) =>
  ({ agent_id: id, name, code: id.toUpperCase(), branch_name: 'Main', active: true, members: 3, week: figures(week), month: figures(month) })
const summary = {
  month: '2026-11', week: { start: '2026-11-23', end: '2026-11-29' },
  items: [
    agent('ag1', 'Ruwan', { confirmed: 1000, waiting: 700, waiting_count: 1, visits: 2 }, { confirmed: 5000, waiting: 700, waiting_count: 1, rejected_count: 1, visits: 6 }),
    agent('ag2', 'Selvi', { confirmed: 250.5 }, { confirmed: 900 }),
  ],
}
let api: any

beforeEach(() => {
  api = {
    salesTeam: {
      assignments: vi.fn(async () => ({ success: true, data: { items: [], agents: [], levels: [] } })),
      overview: vi.fn(async () => ({ success: true, data: { items: [] } })),
      collections: vi.fn(async () => ({ success: true, data: summary })),
      activity: vi.fn(async () => ({
        success: true,
        data: { truncated: true, items: [
          { type: 'collection', id: 'c1', at: '2026-11-23T18:45:00.000Z', who: 'Nimal', ref: 'RC-1', amount: 1000, status: 'pending_verification', note: 'Garden Saver' },
          { type: 'visit', id: 'v1', at: '2026-11-23T04:00:00.000Z', who: 'New Prospect', ref: null, amount: null, status: 'follow_up', note: 'No GPS' },
        ] },
      })),
    },
  }
  window.api = api
})
afterEach(cleanup)

const openCollections = async () => {
  render(<SalesTeamPage />)
  fireEvent.click(screen.getByRole('tab', { name: 'Collections & activity' }))
  await screen.findByText('Ruwan')
}

describe('sales team collections', () => {
  it('opens on targets and only loads collections when that tab is chosen', async () => {
    render(<SalesTeamPage />)
    await screen.findByText(/Nobody is on the sales hierarchy yet/)
    expect(api.salesTeam.collections).not.toHaveBeenCalled()
  })

  it('shows confirmed and waiting money per agent for the week and month, with totals', async () => {
    await openCollections()
    const row = within(screen.getByText('Ruwan').closest('tr') as HTMLElement)
    expect(row.getByText('1,000.00')).toBeInTheDocument()
    expect(row.getByText('5,000.00')).toBeInTheDocument()
    expect(row.getAllByText('+ 700.00 waiting (1)')).toHaveLength(2)
    expect(row.getByText('1 rejected')).toBeInTheDocument()
    expect(row.getByText('2 / 6')).toBeInTheDocument()
    const total = within(screen.getByText('All agents').closest('tr') as HTMLElement)
    expect(total.getByText('1,250.50')).toBeInTheDocument()
    expect(total.getByText('5,900.00')).toBeInTheDocument()
    expect(screen.getByText(/23 Nov/)).toBeInTheDocument()
  })

  it('moves a week at a time and asks for the chosen month', async () => {
    await openCollections()
    fireEvent.change(screen.getByLabelText('Week of'), { target: { value: '2026-11-25' } })
    fireEvent.click(screen.getByRole('button', { name: 'Previous week' }))
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2026-10' } })
    await waitFor(() => expect(api.salesTeam.collections).toHaveBeenLastCalledWith({ week: '2026-11-18', month: '2026-10' }))
  })

  it('opens an agent log for the month, switches to the week, shows Sri Lanka times and says what is missing', async () => {
    await openCollections()
    fireEvent.click(within(screen.getByText('Ruwan').closest('tr') as HTMLElement).getByRole('button', { name: 'Activity' }))
    await screen.findByText('RC-1')
    expect(api.salesTeam.activity).toHaveBeenLastCalledWith({ staff_id: 'ag1', from: '2026-11-01', to: '2026-11-30' })
    expect(screen.getByText(/24 Nov.*00:15/)).toBeInTheDocument()
    expect(screen.getByText('pending verification')).toBeInTheDocument()
    expect(screen.getByText(/places for a customer are not recorded yet/)).toBeInTheDocument()
    expect(screen.getByText(/newest 200 of each type/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'visit' } })
    expect(screen.queryByText('RC-1')).not.toBeInTheDocument()
    expect(screen.getByText('New Prospect')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Selected week' }))
    await waitFor(() => expect(api.salesTeam.activity).toHaveBeenLastCalledWith({ staff_id: 'ag1', from: '2026-11-23', to: '2026-11-29' }))
  })

  it('shows why the report could not be loaded', async () => {
    api.salesTeam.collections = vi.fn(async () => ({ success: false, error: 'The cloud server does not have this report yet. It appears after the server is updated.' }))
    render(<SalesTeamPage />)
    fireEvent.click(screen.getByRole('tab', { name: 'Collections & activity' }))
    await screen.findByText(/does not have this report yet/)
  })
})
