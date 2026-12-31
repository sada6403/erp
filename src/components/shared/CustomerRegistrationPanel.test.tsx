import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import CustomerRegistrationPanel from './CustomerRegistrationPanel'

const reg = {
  id: 'r1', created_at: '2026-12-30T10:00:00Z', full_name: 'Anula P', phone: '0771234567', nic_number: '901234567V',
  address: '12 Lake Rd', notes: 'prefers evening', scheme_name: 'Gold', scheme_number: 'S-1', agent_name: 'Kamal', agent_code: 'A01',
  branch_name: 'Colombo', member_no: 'M100', fee_amount: 500, payment_collected: true, receipt_number: 'R-9', has_nic_front: true, has_nic_back: false,
}
const api = { appRequests: { registrations: vi.fn(), registrationPhoto: vi.fn() } }
beforeEach(() => { vi.clearAllMocks(); (window as any).api = api })

describe('CustomerRegistrationPanel', () => {
  it('shows every entered field and the NIC photo', async () => {
    api.appRequests.registrations.mockResolvedValue({ success: true, data: { items: [reg] } })
    api.appRequests.registrationPhoto.mockResolvedValue({ success: true, data: 'data:image/webp;base64,AAAA' })
    render(<CustomerRegistrationPanel customerId="c1" />)
    expect(await screen.findByText('901234567V')).toBeTruthy()
    expect(screen.getByText('12 Lake Rd')).toBeTruthy()
    expect(screen.getByText('prefers evening')).toBeTruthy()
    expect((await screen.findByAltText('NIC front')).getAttribute('src')).toContain('data:image/webp')
    expect(screen.queryByText('NIC back')).toBeNull()
    expect(api.appRequests.registrationPhoto).toHaveBeenCalledWith('r1', 'front')
  })
  it('stays hidden when not allowed, empty, or failing', async () => {
    api.appRequests.registrations.mockResolvedValue({ success: false, error: 'forbidden' })
    const { container, rerender } = render(<CustomerRegistrationPanel customerId="c1" />)
    await waitFor(() => expect(api.appRequests.registrations).toHaveBeenCalled())
    expect(container.innerHTML).toBe('')
    api.appRequests.registrations.mockResolvedValue({ success: true, data: { items: [] } })
    rerender(<CustomerRegistrationPanel customerId="c2" />)
    await waitFor(() => expect(api.appRequests.registrations).toHaveBeenCalledTimes(2))
    expect(container.innerHTML).toBe('')
  })
})
