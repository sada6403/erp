import { renderHook, waitFor, act, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePosCatalog } from './usePosCatalog'

afterEach(cleanup)

describe('local catalog lifecycle', () => {
  it('loads local products offline, refreshes on sync and retains a usable snapshot on refresh failure', async () => {
    let changed = () => {}
    const list = vi.fn().mockResolvedValue({ success: true, data: [{ id: 'p', name: 'Milk', sku: 'M', is_active: true, selling_price: 100 }] })
    const unsubscribe = vi.fn()
    Object.defineProperty(window, 'api', { configurable: true, value: {
      products: { search: list }, on: (event: string, cb: () => void) => {
        if (event === 'sync:dataChanged') { changed = cb; return unsubscribe }
        return () => {}
      },
    } })
    const { result, unmount } = renderHook(() => usePosCatalog('B1', undefined, undefined, 'Milk'))
    await waitFor(() => expect(result.current.catalog?.lookup('M')?.selling_price).toBe(100))
    expect(list).toHaveBeenCalledWith('Milk', { branch_id: 'B1' })
    list.mockResolvedValueOnce({ success: false, error: 'Local refresh failed' })
    act(() => changed())
    await waitFor(() => expect(result.current.error).toBe('Local refresh failed'))
    expect(result.current.catalog?.lookup('M')?.selling_price).toBe(100)
    unmount()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('never exposes the previous branch catalog while the next branch is loading', async () => {
    const list = vi.fn().mockResolvedValueOnce({ success: true, data: [{ id: 'p', name: 'Milk', sku: 'M', is_active: true }] })
      .mockImplementationOnce(() => new Promise(() => {}))
    Object.defineProperty(window, 'api', { configurable: true, value: { products: { search: list }, on: () => () => {} } })
    const { result, rerender } = renderHook(({ branch }) => usePosCatalog(branch, undefined, undefined, 'Milk'), { initialProps: { branch: 'B1' } })
    await waitFor(() => expect(result.current.catalog).toBeDefined())
    rerender({ branch: 'B2' })
    expect(result.current.catalog).toBeUndefined()
  })

  it('starts billing without requesting any product master rows', async () => {
    const list = vi.fn(), search = vi.fn()
    Object.defineProperty(window, 'api', { configurable: true, value: { products: { list, search }, on: () => () => {} } })
    const { result } = renderHook(() => usePosCatalog('B1'))
    await waitFor(() => expect(result.current.catalog).toBeDefined())
    expect(list).not.toHaveBeenCalled()
    expect(search).not.toHaveBeenCalled()
  })
  it('uses bounded keyword matches without downloading all user aliases', async () => {
    const snapshot = vi.fn()
    const product = { id: 'rice', name: 'Premium Rice', sku: 'R', is_active: true }
    const search = vi.fn().mockResolvedValue({ success: true, data: [product], keywords_enabled: true,
      catalog_user_id: 'cashier', keyword_matches: [{ productId: 'rice', matchedBy: 'arisi' }] })
    Object.defineProperty(window, 'api', { configurable: true, value: {
      products: { search }, keywords: { snapshot }, on: () => () => {},
    } })
    const { result } = renderHook(() => usePosCatalog('B1', 'cashier', 'session', 'arisi'))
    await waitFor(() => expect(result.current.catalog?.search('arisi')).toEqual([product]))
    expect(result.current.catalog?.match('arisi', 'rice')?.matchedBy).toBe('arisi')
    expect(snapshot).not.toHaveBeenCalled()
  })
  it('binds an exact additional barcode or variant code without a name-search request', async () => {
    const product = { id: 'rice', name: 'Premium Rice', sku: 'R', is_active: true, variant_id: 'small', stock: 4 }
    const searchSku = vi.fn().mockResolvedValue({ success: true, data: product })
    const search = vi.fn()
    Object.defineProperty(window, 'api', { configurable: true, value: { products: { searchSku, search }, on: () => () => {} } })
    const { result } = renderHook(() => usePosCatalog('B1', 'cashier', 'session', 'EXTRA-CODE'))
    await waitFor(() => expect(result.current.catalog?.lookup('EXTRA-CODE')).toEqual(product))
    expect(result.current.catalog?.search('EXTRA-CODE')).toEqual([product])
    expect(search).not.toHaveBeenCalled()
    expect(searchSku).toHaveBeenCalledWith('EXTRA-CODE', { branch_id: 'B1' })
  })
})
