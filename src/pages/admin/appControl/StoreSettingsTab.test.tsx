// App Control > Store settings: payment, delivery date and order branch, saving only what was edited.
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import StoreSettingsTab from './StoreSettingsTab'

const settings = {
  ordering_enabled: '1', maintenance_message: '', min_app_version: '1.0.0', delivery_flat_fee: '0', delivery_free_over: '', download_link: '',
  bank_transfer_enabled: '1', bank_transfer_instructions: '', default_branch_id: '', estimated_delivery_days: '2', smartbuy_membership_fee: '1000',
}
let api: any
let current: Record<string, string>

beforeEach(() => {
  current = { ...settings }
  api = {
    onlineStore: {
      settingsGet: vi.fn(async () => ({ success: true, data: { ...current } })),
      settingsSave: vi.fn(async (changes: Record<string, string>) => { Object.assign(current, changes); return { success: true } }),
      deliveryList: vi.fn(async () => ({ success: true, data: [{ id: 'b1', name: 'Main' }, { id: 'b2', name: 'Kandy' }] })),
    },
  }
  window.api = api
})
afterEach(cleanup)

const save = () => screen.getByRole('button', { name: 'Save settings' })

describe('store settings', () => {
  it('sends only what was edited, and nothing until something is', async () => {
    render(<StoreSettingsTab />)
    await screen.findByLabelText('Bank account details shown at checkout')
    expect(save()).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Bank account details shown at checkout'), { target: { value: 'Account 001-234' } })
    fireEvent.change(screen.getByLabelText('Delivery date on new orders (days)'), { target: { value: '3' } })
    await screen.findByRole('option', { name: 'Kandy' })
    fireEvent.change(screen.getByLabelText('Branch that receives app orders'), { target: { value: 'b2' } })
    fireEvent.click(save())
    await waitFor(() => expect(api.onlineStore.settingsSave).toHaveBeenCalledWith({ bank_transfer_instructions: 'Account 001-234', estimated_delivery_days: '3', default_branch_id: 'b2' }))
    await waitFor(() => expect(save()).toBeDisabled())
  })

  it('M7: the Smart Buy membership fee agents collect is editable (default Rs 1000) and saved on its own', async () => {
    render(<StoreSettingsTab />)
    const fee = await screen.findByLabelText('Smart Buy membership fee (Rs.)')
    expect(fee).toHaveValue(1000)
    fireEvent.change(fee, { target: { value: '1500' } })
    fireEvent.click(save())
    await waitFor(() => expect(api.onlineStore.settingsSave).toHaveBeenCalledWith({ smartbuy_membership_fee: '1500' }))
  })

  it('lets the admin change the delivery fee and the free-delivery amount', async () => {
    current.delivery_flat_fee = '150'
    render(<StoreSettingsTab />)
    const field = async (label: string) => (await screen.findByText(label)).parentElement!.querySelector('input')!
    const fee = await field('Delivery fee (Rs.)'), freeOver = await field('Free delivery over (Rs., blank = never)')
    expect(fee).toHaveValue(150)
    fireEvent.change(fee, { target: { value: '350' } })
    fireEvent.change(freeOver, { target: { value: '5000' } })
    fireEvent.click(save())
    await waitFor(() => expect(api.onlineStore.settingsSave).toHaveBeenCalledWith({ delivery_flat_fee: '350', delivery_free_over: '5000' }))
  })

  it('warns while bank transfer is on without account details', async () => {
    render(<StoreSettingsTab />)
    await screen.findByText(/with no account to pay into/)
    fireEvent.click(screen.getByRole('button', { name: 'Bank transfer ON' }))
    expect(screen.queryByText(/with no account to pay into/)).not.toBeInTheDocument()
    fireEvent.click(save())
    await waitFor(() => expect(api.onlineStore.settingsSave).toHaveBeenCalledWith({ bank_transfer_enabled: '0' }))
  })

  it('keeps showing a saved branch that this PC does not list as active', async () => {
    current.default_branch_id = 'gone'
    render(<StoreSettingsTab />)
    await screen.findByRole('option', { name: 'Saved branch (not active on this PC)' })
    expect(screen.getByLabelText('Branch that receives app orders')).toHaveValue('gone')
    expect(save()).toBeDisabled()
  })
})
