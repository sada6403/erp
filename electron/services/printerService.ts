import { randomUUID } from 'crypto'
import { BrowserWindow, app } from 'electron'
import type { WebContentsPrintOptions } from 'electron'
import { createCompanyStore } from './companyWorkspace'
import path from 'path'
import fs from 'fs'
import { getDb } from '../database'
import { getOrCreateDeviceId } from '../ipc/activation'
import { receiptProfile } from './receiptEscPos'
export { renderHtmlRaster } from './thermalRaster'

const store = createCompanyStore()

export type AssignedModule = 'receipt' | 'invoice' | 'label' | 'kitchen'
export type ConnectionType = 'windows_driver' | 'network_escpos'

export interface PrinterConfigRow {
  id: string
  branch_id: string
  device_id: string
  printer_name: string
  printer_type: string
  connection_type: ConnectionType
  ip_address: string | null
  port: number | null
  paper_size: string | null
  paper_width?: string | null
  chars_per_line?: number | null
  feed_lines?: number | null
  cut_mode?: string | null
  render_mode?: string | null
  assigned_module: AssignedModule
  copies: number
  is_active: number
  created_by: string | null
  created_at: string
  updated_at: string
}

// ─── Identity helpers — thin wrappers over primitives that already exist elsewhere ───

export function getCurrentDeviceId(): string {
  return getOrCreateDeviceId()
}

export function getCurrentBranchId(): string | null {
  const user = store.get('auth_user') as Record<string, unknown> | undefined
  return (user?.branch_id as string) || null
}

// ─── Detection — replaces the printer:listDevices stub ────────────────────

export async function listSystemPrinters(): Promise<Electron.PrinterInfo[]> {
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
  if (!win) return []
  return win.webContents.getPrintersAsync()
}

// ─── CRUD ──────────────────────────────────────────────────────────────────

export function listPrinterConfigs(branchId: string): PrinterConfigRow[] {
  const db = getDb()
  return db.prepare(`
    SELECT * FROM printers WHERE branch_id = ? ORDER BY assigned_module, device_id
  `).all(branchId) as PrinterConfigRow[]
}

export function upsertPrinterConfig(input: {
  id?: string
  branchId: string
  deviceId?: string
  printerName: string
  printerType: string
  connectionType: ConnectionType
  ipAddress?: string | null
  port?: number | null
  paperSize?: string | null
  assignedModule: AssignedModule
  copies?: number
  paperWidth?: string
  charsPerLine?: number
  feedLines?: number
  cutMode?: string
  renderMode?: string
  createdBy?: string | null
}): PrinterConfigRow {
  const db = getDb()
  const id = input.id || randomUUID()
  const deviceId = input.deviceId || ''
  const copies = Math.max(1, Math.trunc(Number(input.copies) || 1))

  db.prepare(`
    INSERT INTO printers (
      id, branch_id, device_id, printer_name, printer_type, connection_type,
      ip_address, port, paper_size, assigned_module, copies, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(branch_id, device_id, assigned_module) DO UPDATE SET
      printer_name    = excluded.printer_name,
      printer_type    = excluded.printer_type,
      connection_type = excluded.connection_type,
      ip_address      = excluded.ip_address,
      port            = excluded.port,
      paper_size      = excluded.paper_size,
      copies          = excluded.copies,
      is_active       = 1,
      updated_at      = datetime('now')
  `).run(
    id, input.branchId, deviceId, input.printerName, input.printerType, input.connectionType,
    input.ipAddress ?? null, input.port ?? null, input.paperSize ?? null, input.assignedModule,
    copies, input.createdBy ?? null
  )

  // Thermal profile for this terminal: paper width, characters per line, feed and cut.
  const profile = receiptProfile({ paper_width: input.paperWidth, chars_per_line: input.charsPerLine, feed_lines: input.feedLines, cut_mode: input.cutMode, render_mode: input.renderMode })
  db.prepare(`UPDATE printers SET paper_width=?, chars_per_line=?, feed_lines=?, cut_mode=?, render_mode=?
    WHERE branch_id = ? AND device_id = ? AND assigned_module = ?`).run(
    profile.paperWidth, profile.charsPerLine, profile.feedLines, profile.cutMode, profile.renderMode,
    input.branchId, deviceId, input.assignedModule)
  const row = db.prepare(`
    SELECT * FROM printers WHERE branch_id = ? AND device_id = ? AND assigned_module = ?
  `).get(input.branchId, deviceId, input.assignedModule) as PrinterConfigRow
  return row
}

export function deletePrinterConfig(id: string): void {
  getDb().prepare(`DELETE FROM printers WHERE id = ?`).run(id)
}

export function getPrinterConfigById(id: string): PrinterConfigRow | null {
  return (getDb().prepare(`SELECT * FROM printers WHERE id = ?`).get(id) as PrinterConfigRow | undefined) || null
}

// ─── Resolution: device-specific override → branch-level default → null ──────

export function resolvePrinterForModule(
  module: AssignedModule,
  opts: { branchId: string; deviceId: string }
): PrinterConfigRow | null {
  const db = getDb()
  const deviceRow = db.prepare(`
    SELECT * FROM printers
    WHERE branch_id = ? AND device_id = ? AND assigned_module = ? AND is_active = 1
  `).get(opts.branchId, opts.deviceId, module) as PrinterConfigRow | undefined
  if (deviceRow) return deviceRow

  const branchDefault = db.prepare(`
    SELECT * FROM printers
    WHERE branch_id = ? AND device_id = '' AND assigned_module = ? AND is_active = 1
  `).get(opts.branchId, module) as PrinterConfigRow | undefined
  return branchDefault || null
}

// ─── Execution — relocated from ipc/printer.ts. `opts` is additive: every
// existing 3-arg call site behaves byte-identically (silent defaults to
// false, no deviceName means "OS default printer", copies defaults to 1). ───

export type PrintDesign = 'dot' | 'thermal' | 'a4' | 'b5' | 'label'

export async function printHtml(
  html: string,
  design: PrintDesign = 'thermal',
  paperType = '80mm',
  opts: { deviceName?: string; silent?: boolean; copies?: number; fitContentHeight?: boolean } = {}
): Promise<void> {
  const tmpPath = path.join(app.getPath('temp'), `invoice-${Date.now()}.html`)
  fs.writeFileSync(tmpPath, html, 'utf-8')
  const windowSize = design === 'thermal'
    ? { width: paperType === '58mm' ? 220 : 302, height: 400 }
    : design === 'dot'
      ? { width: 1000, height: 720 }
      : { width: 860, height: 1200 }

  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({
      width: windowSize.width, height: windowSize.height,
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false }
    })

    win.loadFile(tmpPath)

    win.webContents.on('did-finish-load', async () => {
      const options = printOptionsForDesign(design, paperType, opts)
      const shouldFit = opts.fitContentHeight ?? (design === 'thermal')
      if (shouldFit && design === 'thermal') {
        // Measure body height (not documentElement.scrollHeight which is clamped to window height)
        // so short receipts never feed extra blank paper.
        const px = Number(await win.webContents.executeJavaScript('Math.ceil(Math.max(document.body.getBoundingClientRect().height, document.body.scrollHeight))').catch(() => 0))
        if (px > 0) options.pageSize = { width: (options.pageSize as { width: number }).width, height: thermalPageHeightMicrons(px) }
      }
      win.webContents.print(options, (success, errorType) => {
        win.close()
        try { fs.unlinkSync(tmpPath) } catch { /* ignore */ }
        if (success) resolve()
        else reject(new Error(errorType || 'Print cancelled'))
      })
    })

    win.on('closed', () => {
      try { fs.unlinkSync(tmpPath) } catch { /* ignore */ }
      resolve()
    })
  })
}

/** CSS px (96 dpi) to microns plus a small bottom margin; Electron needs at least 352. */
export function thermalPageHeightMicrons(px: number) {
  return Math.max(30000, Math.min(3000000, Math.ceil(px * 25400 / 96) + 3000))
}

function printOptionsForDesign(
  design: PrintDesign,
  paperType = '80mm',
  opts: { deviceName?: string; silent?: boolean; copies?: number } = {}
): WebContentsPrintOptions {
  const base = {
    silent: opts.silent ?? false,
    printBackground: true,
    landscape: false,
    scaleFactor: 100,
    copies: opts.copies ?? 1,
    ...(opts.deviceName ? { deviceName: opts.deviceName } : {}),
  }

  if (design === 'thermal') {
    return {
      ...base,
      margins: { marginType: 'none' },
      pageSize: { width: paperType === '58mm' ? 58000 : 80000, height: 297000 },
    }
  }
  if (design === 'dot') {
    return {
      ...base,
      margins: { marginType: 'none' },
      pageSize: { width: 241000, height: 279000 },
    }
  }
  if (design === 'label') {
    return {
      ...base,
      margins: { marginType: 'none' },
      pageSize: LABEL_SIZES[paperType] ?? LABEL_SIZES.default,
    }
  }
  if (paperType === 'B5') {
    return {
      ...base,
      margins: { marginType: 'none' },
      // Electron's named pageSize enum has no 'B5' entry — use the ISO B5
      // dimensions (176mm x 250mm) in microns instead.
      pageSize: { width: 176000, height: 250000 },
    }
  }
  return {
    ...base,
    margins: { marginType: 'none' },
    pageSize: paperType === 'A5' ? 'A5' : 'A4',
  }
}

// Common thermal label roll sizes, in microns (width x height).
const LABEL_SIZES: Record<string, { width: number; height: number }> = {
  default:  { width: 50000, height: 30000 },
  '40x30':  { width: 40000, height: 30000 },
  '50x30':  { width: 50000, height: 30000 },
  '58mm':   { width: 58000, height: 40000 },
}

// ─── Convenience wrapper: resolve the assignment, then print through it.
// Falls back to today's unconfigured dialog-print behavior when nothing is
// assigned for this branch/device/module — so an un-configured install
// behaves byte-identically to before this service existed. ──────────────────

export async function printHtmlForModule(
  html: string,
  module: AssignedModule,
  opts: { design: PrintDesign; paperType: string; branchId: string; deviceId: string }
): Promise<void> {
  // Thermal bills are configured under the Receipt purpose in Settings, while
  // full-page invoices use Invoice. Reuse the receipt assignment for thermal
  // invoice payloads so POS bills reach the selected receipt printer.
  const row = resolvePrinterForModule(module, { branchId: opts.branchId, deviceId: opts.deviceId })
    || (module === 'invoice' && opts.design === 'thermal'
      ? resolvePrinterForModule('receipt', { branchId: opts.branchId, deviceId: opts.deviceId })
      : null)
  if (row && row.connection_type === 'windows_driver' && row.printer_name) {
    return printHtml(html, opts.design, opts.paperType, {
      deviceName: row.printer_name, silent: true, copies: row.copies, fitContentHeight: opts.design === 'thermal',
    })
  }
  return printHtml(html, opts.design, opts.paperType, { fitContentHeight: opts.design === 'thermal' })
}

// ─── ESC/POS target resolution only — never touches buildEscPos/sendRawToPrinter.
// 'receipt'/'kitchen' are the only two purposes that make sense over raw
// ESC/POS; legacyFallback preserves today's flat-settings thermal_printer_ip
// behavior for 'receipt' when nothing has been assigned in the new table. ──

export function resolveEscPosTarget(
  module: 'receipt' | 'kitchen',
  opts: { branchId: string; deviceId: string },
  legacyFallback?: { host: string; port: number }
): { host: string; port: number; copies: number } | null {
  const row = resolvePrinterForModule(module, opts)
  if (row && row.connection_type === 'network_escpos' && row.ip_address) {
    return { host: row.ip_address, port: row.port ?? 9100, copies: row.copies }
  }
  if (legacyFallback?.host) return { ...legacyFallback, copies: 1 }
  return null
}
