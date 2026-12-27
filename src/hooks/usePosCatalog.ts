import { useEffect, useState } from 'react'
import { PosCatalog } from '@/lib/posCatalog'
import type { Product } from '@/types'

/** Scoped to the mounted cashier and branch; never shares data across logins. */
export function usePosCatalog(branchId?: string, userId?: string, sessionKey?: string, query = '') {
  const [snapshot, setSnapshot] = useState<{ branchId?: string; userId?: string; sessionKey?: string; query: string; catalog: PosCatalog }>()
  const [error, setError] = useState('')
  useEffect(() => {
    let disposed = false
    let running = false
    let dirty = false
    const refresh = async () => {
      if (running) { dirty = true; return }
      running = true
      try {
        do {
          dirty = false
          // Search is local IPC and bounded by the handler; billing startup never
          // transfers or indexes the complete product master in the renderer.
          const exact = query.trim() ? await window.api.products.searchSku?.(query.trim(), { branch_id: branchId }) : undefined
          if (disposed) return
          if (exact && !exact.success) throw new Error(exact.error || 'Cannot look up local product')
          const exactProduct = exact?.data && typeof exact.data.id === 'string' ? exact.data as Product : undefined
          const res = exactProduct ? { ...exact, data: [exactProduct] } : query.trim() ? await window.api.products.search(query.trim(), { branch_id: branchId }) : { success: true, data: [] }
          if (!res.success) throw new Error(res.error || 'Cannot load local catalog')
          if (res.keywords_enabled && userId && res.catalog_user_id !== userId) throw new Error('Cashier changed; reload catalog')
          if (!disposed) {
            const projection = exactProduct
              ? { query, matches: [{productId:exactProduct.id}], keywordsEnabled:Boolean(res.keywords_enabled), exactCode:query.trim() }
              : res.keywords_enabled ? { query, matches: res.keyword_matches || [], keywordsEnabled: true } : undefined
            setSnapshot({ branchId, userId, sessionKey, query, catalog: new PosCatalog(res.data as Product[], undefined, projection) })
            setError('')
          }
        } while (dirty && !disposed)
      } catch (err) {
        if (!disposed) setError((err as Error).message)
      } finally { running = false }
    }
    const searchTimer = setTimeout(() => { void refresh() }, query.trim() ? 60 : 0)
    const unsubscribe = window.api.on('sync:dataChanged', () => { void refresh() })
    const offProducts = window.api.on('products:updated', () => { void refresh() })
    const offKeywords = window.api.keywords ? window.api.on('keywords:changed', () => { setSnapshot(undefined); void refresh() }) : undefined
    const onFocus = () => { void refresh() }
    window.addEventListener('focus', onFocus)
    window.addEventListener('pos:catalog-refresh', onFocus)
    window.addEventListener('pos:stock-changed', onFocus)
    // Safety net for existing inventory writers without change notifications.
    const timer = setInterval(onFocus, 60_000)
    return () => {
      disposed = true
      clearTimeout(searchTimer)
      clearInterval(timer)
      unsubscribe()
      offProducts()
      offKeywords?.()
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('pos:catalog-refresh', onFocus)
      window.removeEventListener('pos:stock-changed', onFocus)
    }
  }, [branchId, userId, sessionKey, query])
  return { catalog: snapshot?.branchId === branchId && snapshot?.userId === userId && snapshot?.sessionKey === sessionKey && snapshot?.query === query ? snapshot?.catalog : undefined, error }
}
