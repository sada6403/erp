import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import BranchesPage, { formatWhatsAppMessage } from './BranchesPage'

vi.mock('@/store/authStore', () => ({
  useAuthStore: () => ({
    user: {
      id: 'admin-1',
      business_type: 'supermarket',
      permissions: { all: true },
    },
  }),
}))

describe('BranchesPage optional email and User ID login', () => {
  const createBranch = vi.fn()

  beforeEach(() => {
    createBranch.mockReset()
    ;(window as unknown as { api: unknown }).api = {
      admin: {
        branches: {
          list: vi.fn(async () => ({ success: true, data: [] })),
          create: createBranch,
          getPendingStocks: vi.fn(async () => ({ success: true, data: [] })),
        },
        users: {
          list: vi.fn(async () => ({ success: true, data: [] })),
        },
      },
    }
  })

  it('creates a branch without manager email and displays the generated User ID', async () => {
    createBranch.mockResolvedValueOnce({
      success: true,
      data: {
        id: 'branch-1',
        manager_id: 'mgr-1',
        manager_name: 'Kandy Manager',
        manager_login_id: 'kandymanager',
        manager_email: null,
        temporary_password: 'TempPass!123',
        activation_key: 'ACT-1234',
        company_name: 'TK Fresh',
        branch_name: 'Kandy Branch',
        branch_code: 'KDY',
        branch_phone: '',
        email_sent: false,
        email_skipped: true,
        email_error: null,
      },
    })

    render(<BranchesPage />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Branch/i }))

    fireEvent.change(screen.getByPlaceholderText('e.g. Nimal Perera'), {
      target: { value: 'Kandy Manager' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))

    fireEvent.change(screen.getByPlaceholderText('e.g. Kandy Branch'), {
      target: { value: 'Kandy Branch' },
    })
    fireEvent.change(screen.getByPlaceholderText('e.g. 1001'), {
      target: { value: '1234' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))

    expect(screen.getByText('Auto-generated')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Create Branch' }))

    await waitFor(() => {
      expect(createBranch).toHaveBeenCalledWith(expect.objectContaining({
        manager_name: 'Kandy Manager',
        manager_email: '',
        name: 'Kandy Branch',
        branch_pin: '1234',
      }))
    })

    expect(await screen.findByText('kandymanager')).toBeInTheDocument()
    expect(screen.queryByText(/Email was not delivered/i)).not.toBeInTheDocument()
  })

  it('formats WhatsApp share message with Login User ID when email is omitted', () => {
    const msg = formatWhatsAppMessage({
      companyName: 'TK Fresh',
      branchName: 'Kandy Branch',
      branchCode: 'KDY',
      managerName: 'Nimal Perera',
      managerLoginId: 'nimal.kdy',
      managerEmail: null,
      temporaryPassword: 'TempPass!123',
      branchPin: '1234',
      activationKey: 'ACT-1234',
    })

    expect(msg).toContain('*Login User ID:* nimal.kdy')
    expect(msg).not.toContain('*Login Email:*')
    expect(msg).toContain('Login using your User ID and password.')
  })
})
