import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import SchemeAssignmentPicker from './SchemeAssignmentPicker'

const agents = [{ id: 'a1', name: 'Nimal', code: 'AG-1' }, { id: 'a2', name: 'Kamal', code: 'AG-2' }]

describe('SchemeAssignmentPicker', () => {
  afterEach(cleanup)
  it('is open by default and shows no agent list', () => {
    render(<SchemeAssignmentPicker agents={agents} value={{ type: 'open', agentIds: [] }} onChange={vi.fn()} />)
    expect(screen.queryByTestId('assign-agents')).toBeNull()
    expect((screen.getByTestId('assign-open').querySelector('input') as HTMLInputElement).checked).toBe(true)
  })

  it('switching to Assigned asks for agents, and ticking one reports it', () => {
    const onChange = vi.fn()
    const { rerender } = render(<SchemeAssignmentPicker agents={agents} value={{ type: 'open', agentIds: [] }} onChange={onChange} />)
    fireEvent.click(screen.getByTestId('assign-assigned').querySelector('input') as HTMLInputElement)
    expect(onChange).toHaveBeenCalledWith({ type: 'assigned', agentIds: [] })
    rerender(<SchemeAssignmentPicker agents={agents} value={{ type: 'assigned', agentIds: [] }} onChange={onChange} />)
    expect(screen.getByText('Choose at least one agent')).toBeTruthy()
    fireEvent.click(screen.getByLabelText(/Kamal/))
    expect(onChange).toHaveBeenLastCalledWith({ type: 'assigned', agentIds: ['a2'] })
  })

  it('filters the agent list by name or code', () => {
    render(<SchemeAssignmentPicker agents={agents} value={{ type: 'assigned', agentIds: ['a1'] }} onChange={vi.fn()} />)
    fireEvent.change(screen.getByPlaceholderText(/Search agents/), { target: { value: 'ag-2' } })
    expect(screen.queryByLabelText(/Nimal/)).toBeNull()
    expect(screen.getByLabelText(/Kamal/)).toBeTruthy()
    expect(screen.getByText('1 agent(s) selected')).toBeTruthy()
  })
})
