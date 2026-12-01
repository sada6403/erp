// Orders list (search, filters, pages, batch actions) and the order detail page it opens.
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import OrdersPage from './OrdersPage'
import OrderDetailPage from './OrderDetailPage'
import { useAuthStore } from '@/store/authStore'

const row = { id: 'o1', order_number: 'ONL-1001', channel: 'app', status: 'pending', customer_name: 'Rani', branch_name: 'Main', item_count: 1, total_amount: 650, payment_status: 'unpaid', created_at: '2026-11-30 04:00:00' }
const detail = {
  ...row, customer_phone: '0771234567', customer_address: '12 Temple Rd', delivery_fee: 150, account_name: 'Nimal Perera',
  items: [{ id: 'i1', product_name: 'Keeri Samba', quantity: 0.25, unit: 'kg', unit_price: 2000, line_total: 500 }],
  invoice: null, placed_by: { type: 'customer_app', name: 'Nimal Perera' }, on_behalf_of: null,
  history: [{ kind: 'status', status: 'pending', at: '2026-11-30T04:00:00.000Z', by: null }, { kind: 'agent', detail: 'Delivery Dan', at: '2026-11-30 05:00:00', by: 'Asha Admin' }],
}
let api: any

beforeEach(() => {
  api = {
    orders: {
      list: vi.fn(async (f: any) => ({ success: true, data: [row], total: 120, page: f.page, page_size: f.page_size })),
      get: vi.fn(async () => ({ success: true, data: detail })),
      bulkUpdateStatus: vi.fn(async (_ids: string[], _action: string, o: any) => ({
        success: true,
        data: o.include_call_flagged
          ? { target: 'confirmed', eligible: [{ id: 'o1', order_number: 'ONL-1001' }], skipped: [], needs_call: 1 }
          : { target: 'confirmed', eligible: [], skipped: [{ id: 'o1', order_number: 'ONL-1001', reason: 'Call the customer to confirm first' }], needs_call: 1 },
      })),
    },
    admin: { branches: { list: vi.fn(async () => ({ success: true, data: [{ id: 'b1', name: 'Main' }] })) } },
  }
  window.api = api
  useAuthStore.setState({ user: { id: 'admin', name: 'Admin', role: { name: 'Super Admin', permissions: { all: true } } } } as any)
})
afterEach(cleanup)

const app = (at = '/admin/orders') => render(<MemoryRouter initialEntries={[at]}><Routes>
  <Route path="/admin/orders" element={<OrdersPage />} />
  <Route path="/admin/orders/:id" element={<OrderDetailPage />} />
</Routes></MemoryRouter>)
const lastQuery = () => api.orders.list.mock.calls.at(-1)[0]

describe('orders list', () => {
  it('sends search, filters and page to the main process, and goes back to page 1 on a new filter', async () => {
    app()
    await screen.findByText('1–50 of 120')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(lastQuery()).toMatchObject({ page: 2, page_size: 50 }))
    fireEvent.change(screen.getByLabelText('Search orders'), { target: { value: ' rani ' } })
    await waitFor(() => expect(lastQuery()).toMatchObject({ search: 'rani', page: 1 }))
    fireEvent.change(screen.getByLabelText(/^From/), { target: { value: '2026-11-01' } })
    fireEvent.change(await screen.findByLabelText('Branch'), { target: { value: 'b1' } })
    fireEvent.click(screen.getByRole('button', { name: 'confirmed' }))
    await waitFor(() => expect(lastQuery()).toMatchObject({ search: 'rani', date_from: '2026-11-01', branch_id: 'b1', status: 'confirmed', page: 1 }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(lastQuery()).toMatchObject({ search: '', date_from: '', branch_id: '', status: '' }))
  })

  it('previews a batch action and writes only after the second click, including call-flagged orders only when ticked', async () => {
    app()
    fireEvent.click(await screen.findByLabelText('Select order ONL-1001'))
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByRole('button', { name: 'Confirm' }))
    await screen.findByText('Call the customer to confirm first')
    expect(screen.getByRole('button', { name: 'Confirm 0 orders' })).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: /I have called these customers/ }))
    const go = await screen.findByRole('button', { name: 'Confirm 1 order' })
    expect(api.orders.bulkUpdateStatus.mock.calls.every((c: any[]) => c[2].preview)).toBe(true)
    fireEvent.click(go)
    await waitFor(() => expect(api.orders.bulkUpdateStatus).toHaveBeenLastCalledWith(['o1'], 'confirm', { preview: false, include_call_flagged: true, expected: { o1: 'pending' } }))
    await screen.findByText('1 order changed to confirmed.')
    expect(api.orders.get).not.toHaveBeenCalled() // none of those clicks opened the order
  })

  it('opens the detail page from a row and returns to the same filtered list', async () => {
    app('/admin/orders?status=pending&page=2')
    fireEvent.click(await screen.findByText('Rani'))
    await screen.findByRole('heading', { name: 'Order ONL-1001' })
    const items = screen.getByRole('region', { name: 'Items' })
    expect(within(items).getByText('0.25 kg')).toBeInTheDocument()
    expect(within(items).getByText('Rs.2,000 / kg')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Placed by' })).toHaveTextContent('Nimal Perera (customer, mobile app)')
    expect(screen.getByRole('region', { name: 'Delivery' })).toHaveTextContent('12 Temple Rd')
    expect(screen.getByRole('region', { name: 'Payment' })).toHaveTextContent('Not invoiced')
    expect(screen.getByRole('region', { name: 'Status history' })).toHaveTextContent('Delivery agent assigned: Delivery Dan · Asha Admin')
    fireEvent.click(screen.getByRole('button', { name: /Back to orders/ }))
    await waitFor(() => expect(lastQuery()).toMatchObject({ status: 'pending', page: 2 }))
  })

  it('says so when the order cannot be shown', async () => {
    api.orders.get.mockResolvedValue({ success: false, error: 'Order not found' })
    app('/admin/orders/nope')
    expect(await screen.findByRole('status')).toHaveTextContent('Order not found')
  })
})

describe('order buttons', () => {
  const rows = (...data: any[]) => api.orders.list.mockResolvedValue({ success: true, data, total: data.length, page: 1, page_size: 50 })

  it('will not offer dispatch for an app order until it has a standing invoice', async () => {
    rows({ ...row, id: 'a', order_number: 'A', status: 'ready_for_delivery' },
      { ...row, id: 'b', order_number: 'B', status: 'ready_for_delivery', invoice_number: 'RT-1', invoice_status: 'completed' },
      { ...row, id: 'c', order_number: 'C', status: 'ready_for_delivery', invoice_number: 'RT-2', invoice_status: 'cancelled' },
      { ...row, id: 'd', order_number: 'D', status: 'ready_for_delivery', channel: 'pos' })
    app()
    await screen.findByText('RT-2', { exact: false })
    expect(screen.getAllByRole('button', { name: 'Mark dispatched' }).map(b => (b as HTMLButtonElement).disabled)).toEqual([true, false, true, false])
    expect(screen.getByText('Inv RT-2 cancelled')).toBeInTheDocument()
  })

  it('sends the status it showed, warns when unchecked and reloads when the order had changed', async () => {
    rows({ ...row, channel: 'pos' })
    api.orders.updateStatus = vi.fn(async () => ({ success: false, changed: true, error: 'Nothing was saved. Changed to cancelled on the server.' }))
    app()
    fireEvent.click(await screen.findByRole('button', { name: 'Mark confirmed' }))
    await waitFor(() => expect(api.orders.updateStatus).toHaveBeenCalledWith('o1', 'confirmed', { expected_status: 'pending' }))
    await waitFor(() => expect(api.orders.list).toHaveBeenCalledTimes(2))
  })

  it('invoices against the status it showed, and closes and reloads when the order had changed', async () => {
    rows({ ...row, status: 'confirmed' })
    api.orders.convertToInvoice = vi.fn(async () => ({ success: false, changed: true, error: 'Nothing was invoiced. Changed to cancelled on the server.' }))
    app()
    fireEvent.click(await screen.findByRole('button', { name: 'Convert to invoice' }))
    await screen.findByText('Keeri Samba')
    fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }))
    await waitFor(() => expect(api.orders.convertToInvoice).toHaveBeenCalledWith('o1', { price_overrides: [], reason: '', expected_status: 'confirmed' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Create invoice' })).toBeNull())
    expect(api.orders.list).toHaveBeenCalledTimes(2)
  })

  it('asks for a reason before cancelling, and only offers it to managers', async () => {
    rows({ ...row, payment_status: 'paid' })
    api.orders.cancel = vi.fn(async () => ({ success: true }))
    app()
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel order' }))
    const dialog = within(screen.getByRole('heading', { name: 'Cancel order ONL-1001' }).closest('div')!.parentElement!)
    expect(dialog.getByText(/Refund the customer separately/)).toBeInTheDocument()
    const confirm = dialog.getByRole('button', { name: 'Cancel order' })
    expect(confirm).toBeDisabled()
    fireEvent.change(dialog.getByLabelText(/Reason/), { target: { value: '  Customer phoned ' } })
    fireEvent.click(confirm)
    await waitFor(() => expect(api.orders.cancel).toHaveBeenCalledWith('o1', 'Customer phoned', { expected_status: 'pending' }))
    expect(api.orders.get).not.toHaveBeenCalled()

    cleanup()
    useAuthStore.setState({ user: { id: 'c', name: 'Cashier', role: { name: 'Cashier', permissions: { pos: true } } } } as any)
    app()
    await screen.findByRole('button', { name: 'Mark confirmed' })
    expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull()
  })
})
