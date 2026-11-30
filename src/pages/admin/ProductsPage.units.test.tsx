// The "Sold by" selector in the product form follows the unit and is saved with the product.
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ProductsPage from './ProductsPage'
import { useAuthStore } from '@/store/authStore'

const create = vi.fn()

// Every window.api.<area>.<method>() answers with an empty success, except the ones a test cares about.
function anyApi(overrides: Record<string, unknown>) {
  const node = (path: string): any => new Proxy(function () {}, {
    get: (_t, key: string) => (key === 'then' ? undefined : overrides[`${path}${key}`] ?? node(`${path}${key}.`)),
    // `on…` methods are subscriptions and hand back an unsubscribe function
    apply: () => (/\.on([A-Z]\w*)?\.$/.test(`.${path}`) ? () => {} : Promise.resolve({ success: true, data: [] })),
  })
  return node('')
}

beforeEach(() => {
  create.mockReset().mockResolvedValue({ success: true, data: { id: 'new-product' } })
  window.api = anyApi({ 'products.create': create })
  useAuthStore.setState({ user: { id: 'admin', name: 'Admin', role: { name: 'Super Admin', permissions: { all: true } } } } as any)
})
afterEach(cleanup)

describe('product form: unit and sold by', () => {
  it('starts as whole items, follows the unit, and saves the choice', async () => {
    render(<MemoryRouter><ProductsPage /></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: /Add Product/ }))
    const unit = await screen.findByLabelText('Unit of measure')
    const soldBy = screen.getByLabelText('Sold by')
    expect(soldBy).toHaveValue('normal')
    expect(soldBy).toBeDisabled()

    fireEvent.change(unit, { target: { value: 'l' } })
    expect(soldBy).toBeEnabled()
    expect(soldBy).toHaveValue('weight')
    expect(screen.getByText(/Selling price is per 1 l/)).toBeInTheDocument()

    fireEvent.change(unit, { target: { value: 'packet' } })
    expect(soldBy).toHaveValue('normal')
    expect(soldBy).toBeDisabled()

    // a bottle counted in ml: the cashier can switch it back to whole items
    fireEvent.change(unit, { target: { value: 'ml' } })
    fireEvent.change(soldBy, { target: { value: 'normal' } })
    expect(soldBy).toHaveValue('normal')

    fireEvent.change(unit, { target: { value: 'kg' } })
    fireEvent.change(screen.getByText(/^Product Name/).parentElement!.querySelector('input')!, { target: { value: 'Loose Sugar' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Product' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ unit: 'kg', sale_by: 'weight' })))
  })
})
