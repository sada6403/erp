import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { useCartStore } from '@/store/cartStore'
import { useAuthStore } from '@/store/authStore'
import { useKeyboard, POS_SHORTCUTS } from '@/hooks/useKeyboard'
import type { Product, Customer } from '@/types'
import type { BillType } from '@/store/cartStore'
import { measuredUnits, splitQuantitySearch } from '@/lib/posQuantity'
import { usePosCatalog } from '@/hooks/usePosCatalog'
import KeywordManager from '@/components/pos/KeywordManager'
import ProductSearch from '@/components/pos/ProductSearch'
import ProductGrid from '@/components/pos/ProductGrid'
import Cart from '@/components/pos/Cart'
import CartQuantityPanel from '@/components/pos/CartQuantityPanel'
import PaymentModal from '@/components/pos/PaymentModal'
import CustomerSearchModal from '@/components/pos/CustomerSearchModal'
import HeldInvoicesModal from '@/components/pos/HeldInvoicesModal'
import PosTestingTools from '@/components/pos/PosTestingTools'
import BranchHubStatus from '@/components/pos/BranchHubStatus'
import HoldNumberModal from '@/components/pos/HoldNumberModal'
import BillRecallPanel, { printSavedBill } from '@/components/pos/BillRecallPanel'
import AppendBillCheckout from '@/components/pos/AppendBillCheckout'
import type { InvoiceDetail } from '@/lib/invoicePrint'
import {
  ShoppingCart, Search, User, Pause, CreditCard, Plus, FileText,
  Receipt, ClipboardList, BadgeDollarSign, Star, RotateCcw, Keyboard, Trash2
} from 'lucide-react'
import toast from 'react-hot-toast'
import { setSystemTheme } from '@/lib/systemTheme'

const BILL_TYPES: { value: BillType; label: string; icon: React.ReactNode; key: string }[] = [
  { value: 'RETAIL',    label: 'Retail',    icon: <Receipt size={13} />,      key: 'Ctrl+1' },
  { value: 'QUOTATION', label: 'Quotation', icon: <ClipboardList size={13} />, key: 'Ctrl+2' },
  { value: 'CREDIT',    label: 'Credit',    icon: <BadgeDollarSign size={13} />, key: 'Ctrl+3' },
]

const TYPE_COLORS: Record<BillType, string> = {
  RETAIL:    'bg-brand-600 text-white border-brand-500 shadow-brand-950/30',
  QUOTATION: 'bg-amber-600 text-white border-amber-500 shadow-amber-950/30',
  CREDIT:    'bg-rose-600 text-white border-rose-500 shadow-rose-950/30',
}

const TYPE_META: Record<BillType, { label: string; accent: string; action: string }> = {
  RETAIL:    { label: 'Retail',    accent: 'text-brand-400', action: 'Payment'   },
  QUOTATION: { label: 'Quotation', accent: 'text-amber-400', action: 'Save Quote'},
  CREDIT:    { label: 'Credit',    accent: 'text-rose-400',  action: 'Credit Bill'},
}

const TYPE_INACTIVE = 'pos-segment-inactive'

export default function POSPage() {
  const cart = useCartStore()
  const { user } = useAuthStore()
  const [showKeywords,setShowKeywords] = useState(false)
  const [searchQuery, setSearchQuery]   = useState('')
  const { catalog, error: catalogError } = usePosCatalog(user?.branch_id || user?.branch?.id, user?.id, `${user?.company_id||''}:${user?.deviceId||''}`, splitQuantitySearch(searchQuery).query)
  const scannerBusy = useRef(false)
  const scannerScope = `${user?.id || ''}:${user?.branch_id || user?.branch?.id || ''}:${user?.company_id || ''}:${user?.deviceId || ''}`
  const activeScannerScope = useRef(scannerScope)
  activeScannerScope.current = scannerScope
  const [quantityProduct, setQuantityProduct] = useState<Product | null>(null)
  const [quantityText, setQuantityText] = useState('')
  const [editQuantityKey, setEditQuantityKey] = useState<string | null>(null)
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null)
  const [showPayment, setShowPayment]   = useState(false)
  const [paymentInitialMethod, setPaymentInitialMethod] = useState<'cash' | 'card'>('cash')
  const [showCustomer, setShowCustomer] = useState(false)
  const [couponPeek, setCouponPeek]     = useState<Record<string, unknown> | null>(null)
  const [showHeld, setShowHeld]         = useState(false)
  const [showHoldNumber, setShowHoldNumber] = useState(false)
  const [showHelp, setShowHelp]         = useState(false)
  const [nextInvoiceNumber, setInvoiceNumber] = useState<string>('')
  const [appendBill, setAppendBill] = useState<InvoiceDetail | null>(null)
  const invoiceNumber = appendBill?.invoice_number || nextInvoiceNumber
  const [categories, setCategories]     = useState<{ id: string; name: string }[]>([])
  const [cartFocusedIdx, setCartFocusedIdx] = useState(-1)
  const [discountRules, setDiscountRules] = useState<Record<string, unknown>[]>([])
  const cartDiscountPlans = useMemo(() => discountRules.filter(rule => rule.scope === 'all' && rule.is_active), [discountRules])
  const [appSettings, setAppSettings]     = useState<Record<string, unknown>>({})
  const searchRef = useRef<HTMLInputElement>(null)
  // Barcode scanners type a whole code in a fast burst. Track that burst so an
  // exact barcode match is added at once, even when the scanner sends no Enter.
  const scanBurst = useRef({ count: 0, last: 0 })
  const lastAutoAdd = useRef(0)
  const allowNegativeStock = Boolean(appSettings.allow_negative_stock || appSettings.business_type === 'supermarket')

  useEffect(() => {
    loadInvoiceNumber(cart.billType)
    loadCategories()
    loadDiscountRules()
    window.api.settings.get().then((res: any) => {
      if (res.success && res.data) setAppSettings(res.data as Record<string, unknown>)
    }).catch(() => {})
    searchRef.current?.focus()
  }, [])

  // Global: any printable key typed while NOT in an input → redirect to search
  useEffect(() => {
    const captureKey = (e: KeyboardEvent) => {
      if (showPayment || showCustomer || showHeld || showHoldNumber || showHelp || quantityProduct || showKeywords || couponPeek) return
      const target = e.target as HTMLElement
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      if (e.key.length !== 1) return          // skip arrows, F-keys, ESC, etc.
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (['+', '=', '-', ' '].includes(e.key) || target.closest('button, [role="button"]')) return
      // Prevent browser from double-inserting the character into the newly focused input
      e.preventDefault()
      // Append (not replace) so fast typing outside the input doesn't drop earlier chars
      setSearchQuery(prev => prev + e.key)
      searchRef.current?.focus()
    }
    window.addEventListener('keydown', captureKey)
    return () => window.removeEventListener('keydown', captureKey)
  }, [showPayment, showCustomer, showHeld, showHoldNumber, showHelp, quantityProduct, showKeywords, couponPeek])

  // Let child modals (e.g. the installment payment step) open the customer picker
  useEffect(() => {
    const openCustomer = () => setShowCustomer(true)
    window.addEventListener('pos:open-customer', openCustomer)
    return () => window.removeEventListener('pos:open-customer', openCustomer)
  }, [])

  useEffect(() => {
    loadInvoiceNumber(cart.billType)
  }, [cart.billType])

  // Reset cart focus when items change
  useEffect(() => {
    if (cartFocusedIdx >= cart.items.length) setCartFocusedIdx(cart.items.length - 1)
  }, [cart.items.length])

  const loadInvoiceNumber = async (type: BillType = 'RETAIL') => {
    try {
      const res = await window.api.invoices.nextNumber(type)
      if (res.success) setInvoiceNumber(res.data as string)
      else toast.error(res.error || 'Failed to generate invoice number')
    } catch (err) {
      toast.error((err as Error).message || 'Failed to generate invoice number')
    }
  }

  const loadCategories = async () => {
    try {
      const res = await window.api.admin.categories.list()
      if (res.success) {
        setCategories([
          { id: '', name: 'All' },
          ...(res.data as { id: string; name: string }[]).filter(c => c.id),
        ])
      } else {
        toast.error(res.error || 'Failed to load categories')
      }
    } catch (err) {
      toast.error((err as Error).message || 'Failed to load categories')
    }
  }

  const loadDiscountRules = async () => {
    try {
      const res = await window.api.discounts.activeMap()
      if (res.success) setDiscountRules(res.data as Record<string, unknown>[])
    } catch { /* auto-discount is a bonus, POS still works without it */ }
  }

  // Most specific active rule wins: product+own-branch > product+global >
  // all-products+own-branch > all-products+global. Mirrors the server-side
  // resolver in electron/ipc/discounts.ts so client/server never disagree.
  const resolveAutoDiscountPct = useCallback((product: Product): number => {
    if (!discountRules.length || !product.selling_price) return 0
    const branchId = ((user as { branch_id?: string } | null)?.branch_id) || null
    let bestSpec = -1
    let bestPct = 0
    for (const r of discountRules) {
      if (!r.is_active) continue
      const isProductRule = r.scope === 'product'
      if (isProductRule && r.product_id !== product.id) continue
      const branchMatch = r.branch_id != null && r.branch_id === branchId
      const spec = isProductRule && branchMatch ? 4 : isProductRule ? 3 : branchMatch ? 2 : 1
      let pct = r.type === 'percentage' ? Number(r.value) : (Number(r.value) / product.selling_price) * 100
      pct = Math.max(0, Math.min(100, pct))
      if (r.max_discount_amount != null) {
        const capPct = Math.max(0, (Number(r.max_discount_amount) / product.selling_price) * 100)
        pct = Math.min(pct, capPct)
      }
      if (spec > bestSpec || (spec === bestSpec && pct > bestPct)) { bestSpec = spec; bestPct = pct }
    }
    return bestPct
  }, [discountRules, user])

  const newInvoice = useCallback(() => {
    setAppendBill(null)
    cart.clear()
    setCartFocusedIdx(-1)
    loadInvoiceNumber(cart.billType)
    setSearchQuery('')
    setSelectedCategory(null)
    searchRef.current?.focus()
    toast.success('New invoice started')
  }, [cart])

  const saveHeldInvoice = useCallback(async (holdNumber: string) => {
    if (cart.items.length === 0) throw new Error('Cart is empty')
    try {
      const res = await window.api.holds.create({
        hold_number: holdNumber,
        bill_type: cart.billType,
        customer_id: cart.customer?.id || null,
        customer_name: cart.customer?.name || null,
        customer: cart.customer,
        items: cart.items,
        global_discount: cart.globalDiscount,
        notes: cart.notes,
        valid_until: cart.validUntil,
        due_date: cart.dueDate,
        total_amount: cart.total,
      })
      if (!res.success) throw new Error(res.error || 'Failed to hold invoice')
      toast.success(res.data?.hold_number ? `Held: ${res.data.hold_number}` : 'Invoice held', { duration: 6000 })
      cart.clear()
      setShowHoldNumber(false)
      setCartFocusedIdx(-1)
      loadInvoiceNumber(cart.billType)
      searchRef.current?.focus()
    } catch (err) {
      throw err
    }
  }, [cart])

  const holdInvoice = useCallback(() => {
    if (appendBill) { toast.error('Finish the extra items or start a new invoice first'); return }
    if (!cart.items.length) { toast.error('Cart is empty'); return }
    setShowHoldNumber(true)
  }, [cart.items.length, appendBill])

  const focusSearch = useCallback(() => {
    searchRef.current?.focus()
    searchRef.current?.select()
  }, [])

  const openDiscount = useCallback(() => {
    window.dispatchEvent(new CustomEvent('pos:openDiscount'))
  }, [])

  const openPayment = useCallback(() => {
    if (cart.items.length > 0) { setPaymentInitialMethod('cash'); setShowPayment(true) }
    else toast.error('Cart is empty')
  }, [cart.items.length])

  const focusProducts = useCallback(() => {
    document.querySelector<HTMLElement>('.pos-product-card')?.focus()
  }, [])

  const cycleCategory = useCallback(() => {
    if (categories.length <= 1) return
    const current = categories.findIndex(c => (selectedCategory || '') === c.id)
    const next = categories[(current + 1 + categories.length) % categories.length]
    setSelectedCategory(next.id || null)
  }, [categories, selectedCategory])

  // Navigate cart items with Ctrl+Arrow
  const navigateCart = useCallback((dir: 1 | -1) => {
    const len = cart.items.length
    if (len === 0) return
    setCartFocusedIdx(prev => {
      const base = prev >= 0 && prev < len ? prev : len - 1
      return Math.max(0, Math.min(len - 1, base + dir))
    })
    // Scroll cart item into view
    setTimeout(() => {
      document.querySelector<HTMLElement>(`[data-cart-idx="${
        Math.max(0, Math.min(cart.items.length - 1, (cartFocusedIdx >= 0 ? cartFocusedIdx : cart.items.length - 1) + dir))
      }"]`)?.focus()
    }, 30)
  }, [cart.items.length, cartFocusedIdx])

  // +/- affect focused cart item (or last item if none focused)
  const changeItemQty = useCallback((delta: number) => {
    const len = cart.items.length
    if (len === 0) return
    const idx = cartFocusedIdx >= 0 && cartFocusedIdx < len ? cartFocusedIdx : len - 1
    const item = cart.items[idx]
    if (!item) return
    const newQty = item.quantity + delta
    if (newQty <= 0) {
      cart.removeItem(item.variant_id || item.product.id)
      setCartFocusedIdx(Math.max(0, idx - 1))
      toast.success(`${item.product.name} removed`)
    } else {
      cart.updateQty(item.variant_id || item.product.id, newQty)
    }
  }, [cart, cartFocusedIdx])

  const removeSelectedItem = useCallback(() => {
    const len = cart.items.length
    if (len === 0) return
    const idx = cartFocusedIdx >= 0 && cartFocusedIdx < len ? cartFocusedIdx : len - 1
    const item = cart.items[idx]
    if (!item) return
    cart.removeItem(item.variant_id || item.product.id)
    setCartFocusedIdx(Math.max(0, idx - 1))
    toast.success(`${item.product.name} removed`)
  }, [cart, cartFocusedIdx])

  // Theme changes go through the single confirmation flow in <ThemeToggle/>
  // (rendered in AppLayout). Alt+T just requests it — no silent toggle.
  const toggleTheme = useCallback(() => {
    window.dispatchEvent(new Event('request-theme-toggle'))
  }, [])

  const handleBillTypeChange = useCallback((type: BillType) => {
    if (appendBill) { toast.error('Extra items keep the original retail bill type'); return }
    if (type === cart.billType) return
    // The cart carries over as-is — same items/qty/discounts/customer, only
    // the document type (and its numbering/prefix, handled by the
    // loadInvoiceNumber effect below reacting to cart.billType) changes.
    // Pricing itself doesn't differ between Retail/Quotation/Credit in this
    // app, so there's nothing to recalculate.
    if (type === 'CREDIT' && !cart.customer) {
      toast('Please select a customer first for credit bills', { icon: '!' })
    }
    cart.setBillType(type)
    toast.success(
      cart.items.length > 0
        ? `Switched to ${type.toLowerCase()} mode — ${cart.items.length} item(s) carried over`
        : `Switched to ${type.toLowerCase()} mode`
    )
  }, [cart, appendBill])

  // Scanner without Enter suffix: add an exact barcode match once the burst ends.
  useEffect(() => {
    const code = splitQuantitySearch(searchQuery).query.trim()
    if (code.length < 6 || scanBurst.current.count < 6 || quantityProduct) return
    const timer = setTimeout(() => {
      if (scanBurst.current.count < 6) return
      if (performance.now() - scanBurst.current.last < 70) return
      scanBurst.current.count = 0
      lastAutoAdd.current = performance.now()
      void handleScannerSubmit(true)
    }, 80)
    return () => clearTimeout(timer)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, catalog, quantityProduct])

  const closeQuantityPanel = useCallback(() => {
    setQuantityProduct(null)
    setEditQuantityKey(null)
    requestAnimationFrame(() => searchRef.current?.focus())
  }, [])

  // F3 / Ctrl+Enter: edit the selected cart line (falls back to the last line)
  const editFocusedQuantity = useCallback(() => {
    const idx = cartFocusedIdx >= 0 && cartFocusedIdx < cart.items.length ? cartFocusedIdx : cart.items.length - 1
    const item = cart.items[idx]
    if (!item) return
    setEditQuantityKey(item.variant_id || item.product.id)
    setQuantityProduct(item.product)
    setQuantityText(String(item.quantity))
  }, [cart.items, cartFocusedIdx])

  useKeyboard([
    { key: 'F1',  handler: newInvoice },
    { key: 'F2',  handler: focusSearch },
    { key: 'F3', handler: editFocusedQuantity },
    { key: 'Enter', ctrl: true, handler: editFocusedQuantity },
    { key: 'F4',  handler: holdInvoice },
    { key: 'F5',  handler: () => setShowHeld(true) },
    { key: 'F6',  handler: openDiscount },
    { key: 'F7',  handler: focusProducts },
    { key: 'b', ctrl: true, handler: () => { const input = document.getElementById('pos-bill-number') as HTMLInputElement; input?.focus(); input?.select() } },
    { key: 'F11', handler: () => setShowCustomer(true) },
    { key: 'F8',  handler: openPayment },
    { key: 'F9', handler: openPayment },
    { key: 'F10', handler: () => { if (cart.items.length) { setPaymentInitialMethod('card'); setShowPayment(true) } } },
    { key: 'F12', handler: openPayment },
    // Bill type switching
    { key: '1', ctrl: true, handler: () => handleBillTypeChange('RETAIL') },
    { key: '2', ctrl: true, handler: () => handleBillTypeChange('QUOTATION') },
    { key: '3', ctrl: true, handler: () => handleBillTypeChange('CREDIT') },
    // Cart navigation
    { key: 'ArrowUp',   ctrl: true, handler: () => navigateCart(-1) },
    { key: 'ArrowDown', ctrl: true, handler: () => navigateCart(1) },
    // Escape: clear search or focus it
    { key: 'Escape', handler: () => { setSearchQuery(''); focusSearch() } },
    // Qty
    { key: '+', handler: () => changeItemQty(1) },
    { key: '+', shift: true, handler: () => changeItemQty(1) },
    { key: '=', handler: () => changeItemQty(1) },
    { key: '-', handler: () => changeItemQty(-1) },
    { key: 'Delete', handler: removeSelectedItem },
    { key: 't', alt: true, handler: toggleTheme },
    { key: 's', ctrl: true, handler: openPayment },
    { key: 'p', ctrl: true, handler: () => { if (appendBill) void printSavedBill(appendBill.id).catch(e => toast.error(e.message)); else window.dispatchEvent(new Event('pos:reprint-bill')) } },
  ], !showPayment && !showHeld && !showHoldNumber && !showCustomer && !showHelp && !quantityProduct && !showKeywords && !couponPeek)

  const handleProductSelect = useCallback((product: Product, customQty?: number) => {
    const currentCart = useCartStore.getState()
    if (customQty === undefined && measuredUnits.has(product.unit?.toLowerCase())) {
      setEditQuantityKey(null)
      setQuantityProduct(product)
      setQuantityText('')
      return
    }

    const isOutOfStock = !product.stock || product.stock <= 0

    if (isOutOfStock && currentCart.billType !== 'QUOTATION' && !allowNegativeStock) {

      toast.error('Out of stock')

      return

    }

    const qty = customQty && customQty > 0 ? customQty : 1

    currentCart.addItem(product, qty, resolveAutoDiscountPct(product))

    // Auto-focus the newly added item (it will be last)

    const updated = useCartStore.getState().items
    setCartFocusedIdx(updated.findIndex(i => (product.variant_id ? i.variant_id === product.variant_id : !i.variant_id && i.product.id === product.id)))

    if (isOutOfStock && allowNegativeStock) {

      toast.success(`${product.name} added (${qty} qty)`, { duration: 900, position: 'bottom-right' })

    } else {

      toast.success(`${product.name} added`, { duration: 900, position: 'bottom-right' })

    }

  }, [resolveAutoDiscountPct, allowNegativeStock])



  const handleScannerSubmit = async (automatic = false) => {

    const { query: rawCode, quantity: requestedQuantity } = splitQuantitySearch(searchQuery)
    const code = rawCode.trim()

    if (!code) return

    if (scannerBusy.current) return
    scannerBusy.current = true
    scanBurst.current.count = 0
    lastAutoAdd.current = performance.now()
    try {

      // 1. Direct SKU / Barcode search

      const res = await window.api.products.searchSku(code, { branch_id: user?.branch_id || user?.branch?.id })
      if (activeScannerScope.current !== scannerScope) return
      if (automatic) {
        const found = res.success && res.data ? res.data as Product & { variant_barcode?: string; extra_barcodes?: string; matched_barcode?: string } : undefined
        const barcodes = found ? [found.barcode, found.variant_barcode, found.matched_barcode, ...String(found.extra_barcodes || '').split('|')] : []
        if (!barcodes.some(barcode => String(barcode || '').trim().toLowerCase() === code.toLowerCase())) return
      }

      if (res.success && res.data) {

        const product = res.data as Product

        const isOutOfStock = !product.stock || product.stock <= 0

        if (isOutOfStock && cart.billType !== 'QUOTATION' && !allowNegativeStock) {

          setSearchQuery('')

          searchRef.current?.focus()

          toast.error('Out of stock in this branch. Check other branches below.')

          return

        }

        handleProductSelect(product, requestedQuantity)

        setSearchQuery('')

        searchRef.current?.focus()

        return

      }



      // 2. Weighing Scale Barcode (EAN-13 format: 20/21/22/23/24 + 5-digit code + 5-digit weight/price + checksum)

      const scaleEnabled = appSettings.weighing_scale_barcode !== false

      if (scaleEnabled && /^(20|21|22|23|24|02)\d{11}$/.test(code)) {

        const itemCode = code.slice(2, 7) // 5 digit code

        const weightValue = parseInt(code.slice(7, 12), 10)

        const scaleQty = weightValue > 0 ? weightValue / 1000 : 1 // grams to kg



        let scaleProductRes = await window.api.products.searchSku(itemCode)

        if (!scaleProductRes.success || !scaleProductRes.data) {

          scaleProductRes = await window.api.products.searchSku(code.slice(0, 7))

        }

        if (!scaleProductRes.success || !scaleProductRes.data) {

          scaleProductRes = await window.api.products.searchSku(itemCode.replace(/^0+/, ''))

        }



        if (scaleProductRes.success && scaleProductRes.data) {

          const product = scaleProductRes.data as Product

          handleProductSelect(product, scaleQty)

          setSearchQuery('')

          searchRef.current?.focus()

          return

        }

      }



      // 3. Gift coupon scanned at the POS

      if (/^CPN-/i.test(code)) {

        const cres = await window.api.coupons.validate(code) as { success: boolean; data?: { valid: boolean; reason?: string; coupon?: Record<string, unknown> } }

        if (cres.success && cres.data?.coupon) {

          setCouponPeek({ ...cres.data.coupon, __valid: cres.data.valid, __reason: cres.data.reason || null })

          setSearchQuery('')

          searchRef.current?.focus()

          return

        }

        setSearchQuery('')

        searchRef.current?.focus()

        toast.error('Coupon not found')

        return

      }



      // 4. Barcode not found -> Clear buffer immediately to avoid concatenating with subsequent scans!

      setSearchQuery('')

      searchRef.current?.focus()

      toast.error(`Barcode not found: ${code}`)

    } catch (err) {
      if (activeScannerScope.current !== scannerScope) return

      setSearchQuery('')

      searchRef.current?.focus()

      toast.error((err as Error).message || 'Failed to look up barcode')

    } finally { scannerBusy.current = false }

  }




  const handleCustomerSelect = (customer: Customer) => {
    cart.setCustomer(customer)
    setShowCustomer(false)
    toast.success(`Customer: ${customer.name}`)
    searchRef.current?.focus()
  }

  const meta = TYPE_META[cart.billType]

  return (
    <div className="pos-shell pos-cashier absolute inset-0 flex flex-col overflow-hidden">
      <div className="pos-utility-row flex items-center gap-3 px-3 py-1 shrink-0 flex-wrap">
      <PosTestingTools />
      <BranchHubStatus />
      {window.api.keywords && <button className="text-xs underline ml-auto" onClick={()=>setShowKeywords(true)}>Search keywords</button>}
      </div>
      {showKeywords && <KeywordManager onClose={()=>setShowKeywords(false)} />}
      {/* Toolbar */}
      <fieldset disabled={showPayment && Boolean(appendBill)} className="pos-toolbar flex flex-wrap items-center gap-2 px-3 py-2 shrink-0 min-w-0">
        {/* Bill type selector */}
        <div className="pos-segment flex items-center gap-1 p-1 rounded-lg border shrink-0">
          {BILL_TYPES.map(bt => (
            <button
              key={bt.value}
              onClick={() => handleBillTypeChange(bt.value)}
              title={`${bt.label} (${bt.key})`}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold border transition-all shadow-sm ${
                cart.billType === bt.value ? TYPE_COLORS[bt.value] : TYPE_INACTIVE
              }`}
            >
              {bt.icon}
              {bt.label}
              <span className="hidden xl:inline kbd text-[9px] ml-0.5 opacity-60">{bt.key}</span>
            </button>
          ))}
        </div>

        <div className="pos-chip hidden 2xl:flex items-center gap-1.5 px-3 py-1.5 rounded-lg border shrink-0">
          <FileText size={13} />
          <span className="text-xs font-mono whitespace-nowrap">{invoiceNumber || 'Generating...'}</span>
        </div>

        {/* Customer button */}
        <button
          onClick={() => setShowCustomer(true)}
          title="Select customer (F11)"
          className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm transition-colors border ${
            cart.billType === 'CREDIT' && !cart.customer
              ? 'bg-rose-950/50 border-rose-700 text-rose-200 hover:bg-rose-900/70'
              : 'pos-chip hover:bg-[var(--pos-hover)]'
          }`}
        >
          <User size={14} className={cart.billType === 'CREDIT' ? 'text-rose-400' : 'text-brand-400'} /><kbd className="kbd">F11</kbd>
          <span className="max-w-32 truncate whitespace-nowrap">
            {cart.customer?.name || (cart.billType === 'CREDIT' ? 'Select Customer' : 'Walk-in')}
          </span>
          
          {cart.customer && (
            <button
              onClick={e => { e.stopPropagation(); cart.setCustomer(null) }}
              className="text-[var(--text-3)] hover:text-red-500 ml-0.5"
              title="Clear customer"
            >×</button>
          )}
        </button>

        {cart.billType === 'CREDIT' && cart.customer && <CreditInfoBadge customerId={cart.customer.id} />}

        <div className="flex-1 min-w-0" />

        <div className="hidden 2xl:flex items-center gap-1.5 text-xs shrink-0" style={{ color: 'var(--text-3)' }}>
          <Star size={13} className="text-amber-400" />
          <span className="whitespace-nowrap">Fast sale</span>
        </div>

        <button onClick={() => setShowHeld(true)} className="btn-ghost btn-sm gap-1.5 shrink-0 whitespace-nowrap" title="View held invoices">
          <Pause size={13} /> Held
        </button>
        <button onClick={newInvoice} className="btn-ghost btn-sm gap-1.5 shrink-0" title="New invoice (F1)">
          <Plus size={13} /> <kbd className="kbd">F1</kbd>
        </button>
        <button onClick={holdInvoice} className="btn-secondary btn-sm gap-1.5 shrink-0 whitespace-nowrap" title="Hold invoice (F4)">
          <Pause size={13} /> Hold <kbd className="kbd">F4</kbd>
        </button>
        <button
          onClick={openPayment}
          disabled={cart.items.length === 0}
          title={`${meta.action} (F12)`}
          className={`shrink-0 whitespace-nowrap btn-sm gap-1.5 font-semibold disabled:opacity-40 ${
            cart.billType === 'RETAIL' ? 'btn-primary' :
            cart.billType === 'QUOTATION' ? 'bg-amber-600 hover:bg-amber-500 text-white rounded-lg px-4' :
            'bg-rose-600 hover:bg-rose-500 text-white rounded-lg px-4'
          }`}
        >
          <CreditCard size={13} />
          {meta.action}
          <kbd className="kbd ml-1 hidden xl:inline">F12</kbd>
        </button>
      </fieldset>

      {!showPayment && <BillRecallPanel disabled={cart.items.length > 0 || Boolean(appendBill)} onAppend={bill => {
        if (useCartStore.getState().items.length) { toast.error('Finish or hold the current cart first'); return }
        cart.clear(); setAppendBill(bill); setSearchQuery(''); focusSearch()
      }} />}
      {appendBill && <div className="px-3 py-2 bg-brand-500/10 border-b border-brand-500/30 flex flex-wrap items-center gap-3 text-sm shrink-0">
        <strong>Adding to {appendBill.invoice_number}</strong><span>Already paid Rs.{Number(appendBill.paid_amount).toLocaleString()}</span><span>Cart below: extra items only</span>
        {!showPayment && <button className="btn-secondary btn-sm ml-auto" onClick={newInvoice}>Exit / New bill · F1</button>}
      </div>}
      <div className="pos-workspace flex flex-1 min-h-0 overflow-hidden">
        {/* Left: Search + Product area */}
        <div className="pos-main-pane flex flex-col flex-1 min-w-0 overflow-hidden" {...(showPayment && appendBill ? { inert: '' } : {})} style={showPayment && appendBill ? { pointerEvents: 'none', opacity: 0.5 } : undefined}>
          <div className="pos-searchbar p-3">
            <div className="relative">
              <Search size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-3)' }} />
              <input
                ref={searchRef}
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                data-pos-search="true"
                onKeyDown={e => {
                  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                    const now = performance.now(), burst = scanBurst.current
                    burst.count = now - burst.last < 50 ? burst.count + 1 : 1
                    burst.last = now
                  }
                  if (e.key === 'Enter' && !searchQuery.trim() && performance.now() - lastAutoAdd.current < 300) {
                    // Trailing Enter from a scanner whose code was already added.
                    e.preventDefault(); e.stopPropagation(); return
                  }
                  if (e.key === 'Enter' && (scannerBusy.current || scanBurst.current.count >= 6 || catalog?.lookup(splitQuantitySearch(searchQuery).query.trim()) || /^\d{6,}$/.test(splitQuantitySearch(searchQuery).query.trim()))) {
                    // Exact barcode/SKU always wins over the fuzzy result order.
                    e.preventDefault()
                    e.stopPropagation()
                    void handleScannerSubmit()
                    return
                  }
                  if (e.key === 'Enter' && (/^CPN-/i.test(searchQuery) || /^(20|21|22|23|24|02)\d{11}$/.test(searchQuery))) {
                    e.preventDefault()
                    e.stopPropagation()
                    void handleScannerSubmit()
                  }
                }}
                placeholder="Search name, SKU, barcode or 5*item (F2)"
                className="input pl-11 pr-10 text-base h-12"
                autoFocus
              />
              {searchQuery && (
                <button
                  onClick={() => { setSearchQuery(''); searchRef.current?.focus() }}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-3)] hover:text-[var(--text-1)]"
                  title="Clear search (ESC)"
                >
                  <RotateCcw size={15} />
                </button>
              )}
            </div>
          </div>

          {categories.length > 1 && (
            <div className="pos-categorybar flex gap-2 px-3 py-2 overflow-x-auto flex-shrink-0">
              {categories.map(cat => (
                <button
                  key={cat.id}
                  onClick={() => setSelectedCategory(cat.id || null)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all border ${
                    (selectedCategory === cat.id || (!selectedCategory && !cat.id))
                      ? 'bg-brand-600 text-white border-brand-500'
                      : 'pos-category-inactive'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
              <span className="text-xs flex items-center gap-1 ml-2 shrink-0" style={{ color: 'var(--text-3)' }}>
                cycle
              </span>
            </div>
          )}

          <div className="pos-catalog flex-1 min-h-0 overflow-y-auto p-3">
            {searchQuery ? (
              <ProductSearch query={splitQuantitySearch(searchQuery).query} catalog={catalog} error={catalogError} onSelect={product => { handleProductSelect(product, splitQuantitySearch(searchQuery).quantity); setSearchQuery(''); searchRef.current?.focus() }} />
            ) : null}
            <div hidden={Boolean(searchQuery)}>
              <ProductGrid categoryId={selectedCategory} onSelect={handleProductSelect} />
            </div>
          </div>
        </div>

        {/* Right: Cart */}
        <div className="pos-cart-pane flex-shrink-0 flex flex-col min-h-0">
          <div className="pos-cart-head flex items-center gap-2 px-4 py-3">
            <ShoppingCart size={16} className={meta.accent} />
            <span className="font-semibold text-sm">{meta.label} Cart</span>
            <span className="ml-auto text-xs font-mono" style={{ color: 'var(--text-3)' }}>{invoiceNumber || '...'}</span>
            {cart.items.length > 0 && <span className="badge-blue">{cart.items.length} items</span>}
            {cart.items.length > 0 && (
              <button
                onClick={() => { if (window.confirm('Clear all items from the cart?')) { cart.clear(); setCartFocusedIdx(-1); searchRef.current?.focus() } }}
                className="btn-ghost btn-sm gap-1 shrink-0 text-red-500 hover:bg-red-500/10"
                title="Clear all items">
                <Trash2 size={13} /> Clear
              </button>
            )}
          </div>
          {quantityProduct && (
            <CartQuantityPanel
              product={quantityProduct}
              initialText={quantityText}
              mode={editQuantityKey ? 'edit' : 'add'}
              onCancel={closeQuantityPanel}
              onSubmit={qty => {
                if (editQuantityKey) cart.updateQty(editQuantityKey, qty)
                else handleProductSelect(quantityProduct, qty)
                setSearchQuery('')
                closeQuantityPanel()
              }}
            />
          )}
          {showPayment && appendBill ? <AppendBillCheckout bill={appendBill} onClose={() => { setShowPayment(false); focusSearch() }} onSuccess={() => { setShowPayment(false); newInvoice() }} /> : <>
          <div className="flex items-center gap-2 px-3 py-2 border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
            <button className="btn-secondary btn-sm" disabled={!cart.items.length} onClick={editFocusedQuantity}>Quantity <kbd className="kbd">F3</kbd></button>
            <button className="btn-secondary btn-sm" disabled={!cart.items.length} onClick={openDiscount}>Discount <kbd className="kbd">F6</kbd></button>
          </div>
          <Cart focusedIdx={cartFocusedIdx} onFocusIdx={setCartFocusedIdx} onPay={openPayment}
            discountPlans={cartDiscountPlans} />
          </>}
        </div>
      </div>

      {/* Shortcut hint bar */}
      <div className="shortcut-hint">
        {POS_SHORTCUTS.map(s => (
          <span key={s.key} className="flex items-center gap-1 flex-shrink-0">
            <kbd className="kbd">{s.key}</kbd>
            <span>{s.label}</span>
          </span>
        ))}
        <button
          onClick={() => setShowHelp(h => !h)}
          className="ml-auto flex items-center gap-1 hover:text-[var(--text-1)] transition-colors shrink-0"
          title="Keyboard help"
        >
          <Keyboard size={12} />
          
          <span>Help</span>
        </button>
      </div>

      {/* Modals */}
      {showPayment && !appendBill && (
        <PaymentModal
          keyboardActive={!showCustomer}
          invoiceNumber={invoiceNumber}
          initialMethod={paymentInitialMethod}
          billType={cart.billType}
          onClose={() => { setShowPayment(false); searchRef.current?.focus() }}
          onSuccess={() => {
            setShowPayment(false)
            window.dispatchEvent(new Event('pos:catalog-refresh'))
            cart.clear()
            setCartFocusedIdx(-1)
            loadInvoiceNumber(cart.billType)
            // Refresh product-grid stock counts now that the sale deducted stock
            window.dispatchEvent(new Event('pos:stock-changed'))
            searchRef.current?.focus()
            toast.success(
              cart.billType === 'QUOTATION' ? 'Quotation saved!' :
              cart.billType === 'CREDIT'    ? 'Credit bill created!' :
              'Invoice completed!'
            )
          }}
        />
      )}
      {showCustomer && (
        <CustomerSearchModal
          onSelect={handleCustomerSelect}
          onClose={() => { setShowCustomer(false); searchRef.current?.focus() }}
        />
      )}
      {showHeld && <HeldInvoicesModal onClose={() => setShowHeld(false)} />}
      {showHoldNumber && <HoldNumberModal onSubmit={saveHeldInvoice} onClose={() => { setShowHoldNumber(false); requestAnimationFrame(() => searchRef.current?.focus()) }} />}
      {showHelp && <KeyboardHelpOverlay onClose={() => setShowHelp(false)} />}
      {couponPeek && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4"
          onClick={() => { setCouponPeek(null); searchRef.current?.focus() }}>
          <div className="bg-surface-800 rounded-2xl p-6 w-full max-w-sm border border-slate-700" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-bold" style={{ color: 'var(--text-1)' }}>Gift Coupon</h3>
              <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${couponPeek.__valid ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'}`}>
                {couponPeek.__valid ? 'Valid' : String(couponPeek.status || 'invalid')}
              </span>
            </div>
            <p className="font-mono text-sm mb-3" style={{ color: 'var(--text-2)' }}>{String(couponPeek.code)}</p>
            <div className="space-y-1.5 text-sm" style={{ color: 'var(--text-2)' }}>
              <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>Issued to</span><span>{String(couponPeek.customer_name || 'Bearer')}</span></div>
              <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>Value</span><span>Rs.{Number(couponPeek.initial_value || 0).toFixed(2)}</span></div>
              <div className="flex justify-between font-semibold"><span style={{ color: 'var(--text-3)' }}>Balance</span><span className="text-green-400">Rs.{Number(couponPeek.balance || 0).toFixed(2)}</span></div>
              <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>Valid until</span><span>{couponPeek.valid_until ? String(couponPeek.valid_until).slice(0, 10) : 'No expiry'}</span></div>
            </div>
            {!couponPeek.__valid && couponPeek.__reason ? (
              <p className="text-xs text-red-400 mt-3">{String(couponPeek.__reason)}</p>
            ) : (
              <p className="text-xs mt-3" style={{ color: 'var(--text-3)' }}>Apply this coupon in the payment screen (F8) — Gift Coupon section.</p>
            )}
            <button onClick={() => { setCouponPeek(null); searchRef.current?.focus() }} className="btn-primary w-full mt-4">Close</button>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Keyboard help overlay ────────────────────────────────────────────────────
function KeyboardHelpOverlay({ onClose }: { onClose: () => void }) {
  useKeyboard([{ key: 'Escape', handler: onClose }, { key: 'F10', handler: onClose }])

  const sections = [
    {
      title: 'Invoice',
      rows: [
        ['F1', 'New Invoice'],
        ['F4', 'Hold Invoice'],
        ['F12 / F8', 'Open Payment'],
        ['Ctrl+1', 'Retail Bill'],
        ['Ctrl+2', 'Quotation'],
        ['Ctrl+3', 'Credit Sale'],
      ],
    },
    {
      title: 'Search & Products',
      rows: [
        ['F2', 'Focus Product Search'],
        ['F7', 'Focus Product Grid'],
        ['F3', 'Edit last quantity'],
        ['↑ / ↓', 'Navigate search results'],
        ['Enter', 'Add product to cart'],
        ['ESC', 'Clear search'],
      ],
    },
    {
      title: 'Cart',
      rows: [
        ['Ctrl + ↑', 'Select item above'],
        ['Ctrl + ↓', 'Select item below'],
        ['+  or  =', 'Increase qty (selected item)'],
        ['-', 'Decrease qty (selected item)'],
        ['Delete', 'Remove selected item'],
        ['F6', 'Global discount'],
      ],
    },
    {
      title: 'Customer',
      rows: [
        ['F5', 'Resume held bill'],
        ['↑ / ↓', 'Navigate results'],
        ['Enter', 'Select highlighted customer'],
        ['ESC', 'Close customer search'],
      ],
    },
    {
      title: 'Payment Modal',
      rows: [
        ['Ctrl+1', 'Cash payment'],
        ['Ctrl+2', 'Card payment'],
        ['Ctrl+3', 'Bank transfer'],
        ['Ctrl+4', 'Gift voucher'],
        ['Ctrl+5', 'Installment'],
        ['Enter', 'Confirm payment'],
        ['ESC', 'Cancel'],
      ],
    },
    {
      title: 'After Payment',
      rows: [
        ['Enter / F1', 'New Invoice'],
        ['P', 'Print Thermal bill'],
        ['D', 'Print Dot Matrix'],
        ['A', 'Print A4'],
        ['E', 'Email invoice'],
      ],
    },
  ]

  return (
    <div className="fixed inset-0 bg-black/80 z-[200] flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="rounded-2xl border max-w-4xl w-full max-h-[85vh] overflow-y-auto"
        style={{ background: 'var(--bg-card)', borderColor: 'var(--border)' }}
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2">
            <Keyboard size={18} className="text-brand-400" />
            <h2 className="font-bold text-lg" style={{ color: 'var(--text-1)' }}>Keyboard Shortcuts</h2>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs" style={{ color: 'var(--text-3)' }}>Press ESC or F10 to close</span>
            <button onClick={onClose} className="btn-secondary btn-sm">Close</button>
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4 p-6">
          {sections.map(sec => (
            <div key={sec.title} className="rounded-xl p-4 border" style={{ background: 'var(--bg-soft)', borderColor: 'var(--border)' }}>
              <h3 className="text-xs font-bold uppercase tracking-wide mb-3" style={{ color: 'var(--text-3)' }}>{sec.title}</h3>
              <table className="w-full">
                <tbody>
                  {sec.rows.map(([k, label]) => (
                    <tr key={k}>
                      <td className="py-1 pr-3 align-top">
                        <kbd className="kbd text-[10px] whitespace-nowrap">{k}</kbd>
                      </td>
                      <td className="py-1 text-xs" style={{ color: 'var(--text-2)' }}>{label}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
        <div className="px-6 pb-5 text-center text-xs" style={{ color: 'var(--text-3)' }}>
          Mouse is optional — every action is reachable with the keyboard
        </div>
      </div>
    </div>
  )
}

function CreditInfoBadge({ customerId }: { customerId: string }) {
  const [info, setInfo] = useState<{ credit_limit: number; outstanding_due: number; available_credit: number } | null>(null)

  useEffect(() => {
    window.api.invoices.creditSummary(customerId).then((res: { success: boolean; data: unknown }) => {
      if (res.success) setInfo(res.data as typeof info)
    }).catch(() => {})
  }, [customerId])

  if (!info) return null

  const isLow = info.available_credit < info.credit_limit * 0.2
  return (
    <div className={`hidden xl:flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs border ${
      isLow ? 'bg-red-950/40 border-red-700 text-red-300' : 'bg-emerald-950/40 border-emerald-700 text-emerald-300'
    }`}>
      <span>Credit: Rs.{info.available_credit.toLocaleString()} available</span>
    </div>
  )
}
