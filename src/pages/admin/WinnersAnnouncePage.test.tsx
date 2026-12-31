import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react'
import WinnersAnnouncePage, { type WinnerRow } from './WinnersAnnouncePage'

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/components/shared/PageHeader', () => ({ default: ({ title }: { title: string }) => <h1>{title}</h1> }))

const base: WinnerRow = { draw_id: 'd1', scheme_id: 's1', scheme_name: 'Gold Scheme', cycle_no: 2, draw_date: '2026-12-30T10:00:00Z', member_id: 'm1', member_no: 4, customer_id: 'c1', customer_name: 'Anula P',
  phone_masked: '077XXX123', default_amount: 5000, announcement_id: null, award_amount: null, status: 'pending', announced_at: null, approved_at: null, redeemed: false, has_app_account: true }
const api = { winners: { list: vi.fn(), announce: vi.fn(), approve: vi.fn() } }
beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
  ;(window as unknown as { api: unknown }).api = api
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})

describe('WinnersAnnouncePage', () => {
  it('announces a pending winner with the typed award amount', async () => {
    api.winners.list.mockResolvedValue({ success: true, data: { items: [base] } })
    api.winners.announce.mockResolvedValue({ success: true, data: { announcement_id: 'a1', already: false, notified: 3 } })
    render(<WinnersAnnouncePage />)
    const input = await screen.findByLabelText(/Award for Anula P cycle 2/)
    fireEvent.change(input, { target: { value: '4500' } })
    fireEvent.click(screen.getByRole('button', { name: /Announce/ }))
    await waitFor(() => expect(api.winners.announce).toHaveBeenCalledWith({ draw_id: 'd1', member_id: 'm1', award_amount: 4500 }))
  })

  it('announces with a video link, refuses a link that is not http(s), and shows the link of an announced winner', async () => {
    api.winners.list.mockResolvedValue({ success: true, data: { items: [base] } })
    api.winners.announce.mockResolvedValue({ success: true, data: { announcement_id: 'a1', already: false, notified: 3 } })
    render(<WinnersAnnouncePage />)
    const link = await screen.findByLabelText(/Video link for Anula P cycle 2/)
    fireEvent.change(link, { target: { value: 'javascript:alert(1)' } })
    fireEvent.click(screen.getByRole('button', { name: /Announce/ }))
    expect(api.winners.announce).not.toHaveBeenCalled()
    fireEvent.change(link, { target: { value: 'https://videos.example.com/draw2' } })
    fireEvent.click(screen.getByRole('button', { name: /Announce/ }))
    await waitFor(() => expect(api.winners.announce).toHaveBeenCalledWith({ draw_id: 'd1', member_id: 'm1', award_amount: 5000, video_url: 'https://videos.example.com/draw2' }))
    api.winners.list.mockResolvedValue({ success: true, data: { items: [{ ...base, status: 'announced', announcement_id: 'a1', award_amount: 5000, video_url: 'https://videos.example.com/draw2' }] } })
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }))
    expect((await screen.findByText('Open video')).getAttribute('href')).toBe('https://videos.example.com/draw2')
  })

  it('approves an announced winner, and not twice once credited', async () => {
    api.winners.list.mockResolvedValue({ success: true, data: { items: [{ ...base, status: 'announced', announcement_id: 'a1', award_amount: 4500 }] } })
    api.winners.approve.mockResolvedValue({ success: true, data: { announcement_id: 'a1', already: false, credited_amount: 4500, wallet_balance: 6000 } })
    const { unmount } = render(<WinnersAnnouncePage />)
    fireEvent.click(await screen.findByRole('button', { name: /Approve & credit wallet/ }))
    await waitFor(() => expect(api.winners.approve).toHaveBeenCalledWith({ announcement_id: 'a1' }))
    unmount()
    api.winners.list.mockResolvedValue({ success: true, data: { items: [{ ...base, status: 'credited', announcement_id: 'a1', award_amount: 4500, approved_at: '2026-12-31T08:00:00Z' }] } })
    render(<WinnersAnnouncePage />)
    expect(await screen.findByText('Credited to wallet')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull()
  })

  it('will not offer the wallet credit to a winner who already took the prize as a product', async () => {
    api.winners.list.mockResolvedValue({ success: true, data: { items: [{ ...base, status: 'announced', announcement_id: 'a1', award_amount: 4500, redeemed: true }] } })
    render(<WinnersAnnouncePage />)
    const btn = await screen.findByRole('button', { name: /Approve & credit wallet/ })
    expect((btn as HTMLButtonElement).disabled).toBe(true)
  })
})
