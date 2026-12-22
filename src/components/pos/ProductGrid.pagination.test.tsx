import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ProductGrid from './ProductGrid'

vi.mock('@/store/authStore', () => ({ useAuthStore: () => ({ user: { id: 'cashier', branch_id: 'branch' } }) }))
afterEach(cleanup)

function fixture(list: ReturnType<typeof vi.fn>) {
  Object.defineProperty(window, 'api', { configurable: true, value: {
    products: { list, uomListAll: vi.fn().mockResolvedValue({ success: true, data: [] }) }, on: () => () => {},
  } })
}
const rows = (offset: number, count: number) => Array.from({ length: count }, (_, i) => ({
  id: String(offset + i), name: `Product ${offset + i}`, sku: `SKU${offset + i}`,
  selling_price: 100, stock: 10, min_stock_level: 2, unit: 'pcs',
}))

it('bounds grid rows and requests branch-scoped pages with one lookahead row', async () => {
  const list = vi.fn(async ({ offset }) => ({ success: true, data: rows(offset, offset ? 2 : 61) }))
  fixture(list)
  render(<ProductGrid categoryId={null} onSelect={vi.fn()} />)
  await screen.findByText('Product 0')
  expect(screen.queryByText('Product 60')).toBeNull()
  expect(list).toHaveBeenCalledWith({ category_id: undefined, branch_id: 'branch', is_active: true, limit: 61, offset: 0, metadata: false })
  expect(window.api.products.uomListAll).toHaveBeenCalledWith(rows(0,60).map(row=>row.id))
  fireEvent.click(screen.getByRole('button', { name: 'Next products' }))
  await screen.findByText('Product 60')
  expect(screen.queryByText('Product 0')).toBeNull()
  expect((screen.getByRole('button', { name: 'Next products' }) as HTMLButtonElement).disabled).toBe(true)
  expect(list.mock.calls.every(([filters]) => filters.limit === 61)).toBe(true)
})

it('ignores a late result from a previous category', async () => {
  let resolveOld!: (value: unknown) => void
  const list = vi.fn().mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
    .mockResolvedValue({ success: true, data: rows(100, 1) })
  fixture(list)
  const { rerender } = render(<ProductGrid categoryId="old" onSelect={vi.fn()} />)
  rerender(<ProductGrid categoryId="new" onSelect={vi.fn()} />)
  await screen.findByText('Product 100')
  resolveOld({ success: true, data: rows(0, 1) })
  await waitFor(() => expect(screen.queryByText('Product 0')).toBeNull())
  expect(screen.getByText('Product 100')).toBeTruthy()
})
