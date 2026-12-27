import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  branchId: 'branch-1' as string | null,
  deviceId: 'device-1',
  appSettings: {} as Record<string, unknown>,
  devicePrinterRow: null as Record<string, unknown> | null,
  branchPrinterRow: null as Record<string, unknown> | null,
  voucherRow: undefined as Record<string, unknown> | undefined,
  measuredPx: 380,
  executeJsError: false,
  printCalls: [] as Array<Record<string, unknown>>,
  socketWrites: [] as Array<{ host: string; port: number; data: Buffer }>,
  socketError: null as string | null,
  resolveInvoiceHtmlCalls: 0,
}))

vi.mock('electron', () => {
  class MockBrowserWindow {
    webContents = {
      executeJavaScript: vi.fn(async () => {
        if (state.executeJsError) throw new Error('eval failed')
        return state.measuredPx
      }),
      print: vi.fn((options: Record<string, unknown>, cb: (success: boolean, errorType?: string) => void) => {
        state.printCalls.push(options)
        cb(true)
      }),
      on: vi.fn((event: string, cb: () => void) => {
        if (event === 'did-finish-load') {
          queueMicrotask(() => { void cb() })
        }
      }),
    }
    loadFile = vi.fn(async () => {})
    close = vi.fn()
    on = vi.fn()
    static getFocusedWindow = vi.fn(() => null)
    static getAllWindows = vi.fn(() => [])
  }

  return {
    app: { getPath: () => process.env.TEMP || '/tmp' },
    BrowserWindow: MockBrowserWindow,
    dialog: { showSaveDialog: vi.fn() },
    shell: { openExternal: vi.fn() },
  }
})

vi.mock('net', () => {
  class MockSocket {
    private errorCb: ((err: Error) => void) | null = null
    private host = ''
    private port = 0
    once(event: string, cb: (err: Error) => void) {
      if (event === 'error') this.errorCb = cb
      return this
    }
    connect(port: number, host: string, cb: () => void) {
      this.host = host
      this.port = port
      if (state.socketError && this.errorCb) {
        queueMicrotask(() => this.errorCb!(new Error(state.socketError!)))
        return this
      }
      queueMicrotask(() => cb())
      return this
    }
    write(data: Buffer, cb: () => void) {
      state.socketWrites.push({ host: this.host, port: this.port, data })
      queueMicrotask(() => cb())
      return true
    }
    end() { return this }
    destroy() { return this }
  }
  return { default: { Socket: MockSocket }, Socket: MockSocket }
})

vi.mock('../database', () => ({
  getDb: () => ({
    prepare: (sql: string) => ({
      get: (...args: unknown[]) => {
        if (sql.includes('FROM invoices')) return state.voucherRow
        if (sql.includes('FROM printers')) {
          const deviceId = args[1]
          return deviceId === '' ? state.branchPrinterRow : state.devicePrinterRow
        }
        return undefined
      },
      all: () => [],
      run: () => ({}),
    }),
  }),
}))

vi.mock('./companyWorkspace', () => ({
  createCompanyStore: () => ({
    get: (key: string) => {
      if (key === 'auth_user') return state.branchId ? { branch_id: state.branchId } : undefined
      if (key === 'app_settings') return state.appSettings
      return undefined
    },
  }),
}))

vi.mock('../ipc/activation', () => ({
  getOrCreateDeviceId: () => state.deviceId,
}))

vi.mock('./auditLog', () => ({
  logAudit: vi.fn(),
}))

vi.mock('../templates/invoiceTemplates', async () => {
  const actual = await vi.importActual<typeof import('../templates/invoiceTemplates')>('../templates/invoiceTemplates')
  return {
    ...actual,
    resolveInvoiceHtml: vi.fn(async () => {
      state.resolveInvoiceHtmlCalls += 1
      return '<html><body><div>Invoice</div></body></html>'
    }),
  }
})

import {
  printHtml,
  printOptionsForDesign,
  pxToThermalHeightMicrons,
} from './printerService'
import {
  buildEscPos,
  formatEscPosDate,
  registerPrinterHandlers,
} from '../ipc/printer'
import type { InvoicePayload } from '../templates/invoiceTemplates'

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()

const basePayload: InvoicePayload = {
  invoice_number: 'INV-1001',
  invoice_date: '2026-12-27T03:15:25.000Z',
  cashier_name: 'Alice',
  customer_name: 'Walk-in',
  items: [
    { product_name: 'Coffee Beans', sku: 'CB-1', quantity: 2, unit_price: 500, line_total: 1000 },
  ],
  subtotal: 1000,
  discount_amount: 0,
  tax_amount: 0,
  total_amount: 1000,
  paid_amount: 1000,
  change_amount: 0,
  payment_method: 'cash',
}

beforeEach(() => {
  state.branchId = 'branch-1'
  state.deviceId = 'device-1'
  state.appSettings = { company_name: 'Test Store', currency_symbol: 'Rs.' }
  state.devicePrinterRow = null
  state.branchPrinterRow = null
  state.voucherRow = undefined
  state.measuredPx = 380
  state.executeJsError = false
  state.printCalls = []
  state.socketWrites = []
  state.socketError = null
  state.resolveInvoiceHtmlCalls = 0
  handlers.clear()
  registerPrinterHandlers({
    handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) => {
      handlers.set(channel, fn)
    },
  } as never)
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('thermal dynamic pageSize calculation', () => {
  it('converts px to microns with margin and clamps to 50000 minimum', () => {
    expect(pxToThermalHeightMicrons(380)).toBe(Math.ceil((380 * 25400) / 96) + 8000)
    expect(pxToThermalHeightMicrons(40)).toBe(50000)
    expect(pxToThermalHeightMicrons(0)).toBe(150000)
    expect(pxToThermalHeightMicrons(Number.NaN)).toBe(150000)
  })

  it('uses dynamic height and 80mm/58mm widths without 297000 A4 hardcode', () => {
    const opts80 = printOptionsForDesign('thermal', '80mm', { contentHeightMicrons: 108542 })
    expect(opts80.pageSize).toEqual({ width: 80000, height: 108542 })

    const opts58 = printOptionsForDesign('thermal', '58mm', { contentHeightMicrons: 92000 })
    expect(opts58.pageSize).toEqual({ width: 58000, height: 92000 })

    const optsMin = printOptionsForDesign('thermal', '80mm', { contentHeightMicrons: 12000 })
    expect(optsMin.pageSize).toEqual({ width: 80000, height: 50000 })
  })

  it('measures rendered height in BrowserWindow during printHtml for 80mm and 58mm', async () => {
    state.measuredPx = 400
    await printHtml('<html><body>Receipt</body></html>', 'thermal', '80mm', { silent: true })
    expect(state.printCalls).toHaveLength(1)
    expect(state.printCalls[0].pageSize).toEqual({
      width: 80000,
      height: pxToThermalHeightMicrons(400),
    })

    state.measuredPx = 280
    await printHtml('<html><body>Short Receipt</body></html>', 'thermal', '58mm', { silent: true })
    expect(state.printCalls).toHaveLength(2)
    expect(state.printCalls[1].pageSize).toEqual({
      width: 58000,
      height: pxToThermalHeightMicrons(280),
    })
  })

  it('falls back cleanly if height measurement fails in BrowserWindow', async () => {
    state.executeJsError = true
    await printHtml('<html><body>Receipt</body></html>', 'thermal', '80mm')
    expect(state.printCalls).toHaveLength(1)
    expect(state.printCalls[0].pageSize).toEqual({ width: 80000, height: 150000 })
  })
})

describe('non-thermal pageSize preservation', () => {
  it('preserves A4, A5, B5, dot-matrix, and label page sizes', () => {
    expect(printOptionsForDesign('a4', 'A4').pageSize).toBe('A4')
    expect(printOptionsForDesign('a4', 'A5').pageSize).toBe('A5')
    expect(printOptionsForDesign('b5', 'B5').pageSize).toEqual({ width: 176000, height: 250000 })
    expect(printOptionsForDesign('dot', 'dot_matrix').pageSize).toEqual({ width: 241000, height: 279000 })
    expect(printOptionsForDesign('label', 'default').pageSize).toEqual({ width: 50000, height: 30000 })
    expect(printOptionsForDesign('label', '40x30').pageSize).toEqual({ width: 40000, height: 30000 })
  })
})

describe('ESC/POS date formatting and printInvoice routing', () => {
  it('formats ISO invoice_date cleanly and preserves already formatted dates', () => {
    const formatted = formatEscPosDate('2026-12-27T03:15:25.000Z')
    expect(formatted).not.toContain('T03:15:25.000Z')
    expect(formatted).toMatch(/Dec\s+2026/)

    expect(formatEscPosDate('27 Dec 2026, 09:00')).toBe('27 Dec 2026, 09:00')
    expect(formatEscPosDate('')).toBe('')

    const buf = buildEscPos(basePayload, { company_name: 'Test Store', currency_symbol: 'Rs.' })
    const ascii = buf.toString('ascii')
    expect(ascii).not.toContain('2026-12-27T03:15:25.000Z')
    expect(ascii).toContain('Invoice: INV-1001')
    expect(ascii).toContain(`Date: ${formatted}`)
  })

  it('routes thermal printInvoice to network_escpos receipt printer and honors copies', async () => {
    state.devicePrinterRow = {
      id: 'p1',
      branch_id: 'branch-1',
      device_id: 'device-1',
      printer_name: 'Counter LAN',
      printer_type: 'thermal',
      connection_type: 'network_escpos',
      ip_address: '192.168.1.50',
      port: 9100,
      paper_size: '80mm',
      assigned_module: 'receipt',
      copies: 2,
      is_active: 1,
    }

    const printInvoice = handlers.get('printer:printInvoice')!
    const res = await printInvoice({}, { ...basePayload, invoice_design: 'thermal' })

    expect(res).toEqual({ success: true })
    expect(state.socketWrites).toHaveLength(2)
    expect(state.socketWrites[0].host).toBe('192.168.1.50')
    expect(state.socketWrites[0].port).toBe(9100)
    expect(state.resolveInvoiceHtmlCalls).toBe(0)
    expect(state.printCalls).toHaveLength(0)
  })

  it('preserves windows_driver silent print and unconfigured OS dialog print', async () => {
    state.devicePrinterRow = {
      id: 'p2',
      branch_id: 'branch-1',
      device_id: 'device-1',
      printer_name: 'EPSON TM-T82',
      printer_type: 'thermal',
      connection_type: 'windows_driver',
      ip_address: null,
      port: null,
      paper_size: '80mm',
      assigned_module: 'receipt',
      copies: 3,
      is_active: 1,
    }

    const printInvoice = handlers.get('printer:printInvoice')!
    await printInvoice({}, { ...basePayload, invoice_design: 'thermal' })
    expect(state.printCalls).toHaveLength(1)
    expect(state.printCalls[0]).toMatchObject({
      silent: true,
      deviceName: 'EPSON TM-T82',
      copies: 3,
    })

    state.devicePrinterRow = null
    await printInvoice({}, { ...basePayload, invoice_design: 'thermal' })
    expect(state.printCalls).toHaveLength(2)
    expect(state.printCalls[1]).toMatchObject({
      silent: false,
      copies: 1,
    })
    expect(state.printCalls[1].deviceName).toBeUndefined()
  })
})
