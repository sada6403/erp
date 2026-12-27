import ExcelJS from 'exceljs'
import PDFDocument from 'pdfkit'
import { ManagementError, type ManagementContext } from './access'
import { finance } from './finance'
import {
  getAppActivityMonitor,
  getCustomersMonitor,
  getCustomerStatement,
  getSmartBuyMonitor,
  parseMonitoringFilters,
} from './monitoring'

export type ExportReport =
  | 'executive'
  | 'branches'
  | 'staff'
  | 'customers'
  | 'smartbuy'
  | 'app-orders'
  | 'customer-statement'

export type ExportFormat = 'xlsx' | 'pdf'

interface ExportSection {
  title: string
  headers: string[]
  rows: (string | number | null | undefined)[][]
}

const VALID_REPORTS = new Set<ExportReport>([
  'executive',
  'branches',
  'staff',
  'customers',
  'smartbuy',
  'app-orders',
  'customer-statement',
])

const fmtNum = (v: unknown) => {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0
}

const fmtStr = (v: unknown) => (v == null ? '—' : String(v))
const fmtDate = (v: unknown) => (v ? String(v).slice(0, 10) : '—')

function withDefaultDates(query: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(query.toString())
  const now = new Date()
  if (!next.get('to')) next.set('to', now.toISOString().slice(0, 10))
  if (!next.get('from')) {
    next.set('from', new Date(now.getTime() - 29 * 86400000).toISOString().slice(0, 10))
  }
  return next
}

async function buildReportData(
  ctx: ManagementContext,
  report: ExportReport,
  query: URLSearchParams
): Promise<{ title: string; subtitle: string; sections: ExportSection[] }> {
  const q = withDefaultDates(query)
  const from = q.get('from') || ''
  const to = q.get('to') || ''
  const filters = parseMonitoringFilters(q)

  if (report === 'executive') {
    const data = await finance(ctx, q) as Record<string, unknown>
    const branches = Array.isArray(data.branches) ? (data.branches as Record<string, unknown>[]) : []
    return {
      title: 'Executive Financial Summary',
      subtitle: `Period: ${from} to ${to}`,
      sections: [
        {
          title: 'Key Metrics',
          headers: ['Metric', 'Value'],
          rows: [
            ['Gross Sales', fmtNum(data.grossSales)],
            ['Total Sales', fmtNum(data.totalSales)],
            ['Net Sales', fmtNum(data.netSales)],
            ['COGS', fmtNum(data.cogs)],
            ['Gross Profit', fmtNum(data.grossProfit)],
            ['Operating Expenses', fmtNum(data.operatingExpenses)],
            ['Net Profit', fmtNum(data.netProfit)],
            ['Cumulative Net Profit', fmtNum(data.cumulativeNetProfit)],
            ['ROI (%)', data.roi == null ? '—' : fmtNum(data.roi)],
            ['Purchase Cost', fmtNum(data.purchaseCost)],
          ],
        },
        {
          title: 'Branch Breakdown',
          headers: ['Branch', 'Net Sales', 'COGS', 'Gross Profit', 'Expenses', 'Net Profit'],
          rows: branches.map(b => [
            fmtStr(b.name),
            fmtNum(b.netSales),
            fmtNum(b.cogs),
            fmtNum(b.grossProfit),
            fmtNum(b.expenses),
            fmtNum(b.netProfit),
          ]),
        },
      ],
    }
  }

  if (report === 'branches') {
    const data = await finance(ctx, q) as Record<string, unknown>
    const branches = Array.isArray(data.branches) ? (data.branches as Record<string, unknown>[]) : []
    return {
      title: 'Branch Performance Report',
      subtitle: `Period: ${from} to ${to}`,
      sections: [
        {
          title: 'Branches',
          headers: ['Branch', 'Net Sales', 'COGS', 'Gross Profit', 'Expenses', 'Net Profit'],
          rows: branches.map(b => [
            fmtStr(b.name),
            fmtNum(b.netSales),
            fmtNum(b.cogs),
            fmtNum(b.grossProfit),
            fmtNum(b.expenses),
            fmtNum(b.netProfit),
          ]),
        },
      ],
    }
  }

  if (report === 'staff') {
    const data = await finance(ctx, q) as Record<string, unknown>
    const employees = Array.isArray(data.employees) ? (data.employees as Record<string, unknown>[]) : []
    const managers = Array.isArray(data.managerPerformance)
      ? (data.managerPerformance as Record<string, unknown>[])
      : []
    const sections: ExportSection[] = [
      {
        title: 'Staff Performance',
        headers: ['Name', 'Role', 'Status', 'Target', 'Achieved Sales', 'Achievement %', 'COGS', 'Gross Profit'],
        rows: employees.map(e => [
          fmtStr(e.name),
          fmtStr(e.role_code),
          fmtStr(e.status),
          fmtNum(e.target),
          fmtNum(e.achieved),
          e.achievement == null ? '—' : fmtNum(e.achievement),
          e.cogs == null ? '—' : fmtNum(e.cogs),
          e.grossProfit == null ? '—' : fmtNum(e.grossProfit),
        ]),
      },
    ]
    if (managers.length) {
      sections.push({
        title: 'Manager Roll-up',
        headers: ['Manager', 'Role', 'Scope', 'Scope Sales', 'COGS', 'Gross Profit', 'Net Profit', 'Team Achievement %'],
        rows: managers.map(m => [
          fmtStr(m.name),
          fmtStr(m.role_code),
          fmtStr(m.scope_type),
          fmtNum(m.scopeSales),
          fmtNum(m.scopeCogs),
          fmtNum(m.scopeGrossProfit),
          fmtNum(m.scopeNetProfit),
          m.teamAchievement == null ? (m.directAchievement == null ? '—' : fmtNum(m.directAchievement)) : fmtNum(m.teamAchievement),
        ]),
      })
    }
    return {
      title: 'Staff & Manager Performance Report',
      subtitle: `Period: ${from} to ${to}`,
      sections,
    }
  }

  if (report === 'customers') {
    const data = await getCustomersMonitor(ctx.companyId, filters, ctx)
    return {
      title: 'Customer Profit & Activity Report',
      subtitle: `Generated: ${new Date().toISOString().slice(0, 10)} | Total Scoped: ${data.total}`,
      sections: [
        {
          title: 'Customers',
          headers: ['Name', 'Phone', 'Branch', 'Orders', 'Order Sum', 'Net Sales', 'COGS', 'Gross Profit', 'Margin %', 'Status'],
          rows: data.items.map(c => [
            fmtStr(c.name),
            fmtStr(c.phone),
            fmtStr(c.branchName),
            c.orderCount,
            fmtNum(c.orderSum),
            fmtNum(c.netSales),
            fmtNum(c.cogs),
            fmtNum(c.grossProfit),
            c.marginPct == null ? '—' : fmtNum(c.marginPct),
            c.isActive ? 'Active' : 'Inactive',
          ]),
        },
      ],
    }
  }

  if (report === 'smartbuy') {
    const data = await getSmartBuyMonitor(ctx.companyId, filters, ctx)
    return {
      title: 'SmartBuy Monitor Report',
      subtitle: `Period: ${from} to ${to}`,
      sections: [
        {
          title: 'Schemes',
          headers: ['Scheme #', 'Name', 'Branch', 'Status', 'Joined', 'Required', 'Collected', 'Pending'],
          rows: data.schemes.map(s => [
            fmtStr(s.schemeNumber),
            fmtStr(s.name),
            fmtStr(s.branchName),
            fmtStr(s.status),
            fmtNum(s.joinedMembers),
            fmtNum(s.requiredMembers),
            fmtNum(s.collected),
            fmtNum(s.pending),
          ]),
        },
        {
          title: 'Recent Winners & Credits',
          headers: ['Customer', 'Scheme', 'Cycle', 'Redemption', 'Shopping Credit', 'Redeemed', 'Remaining Balance'],
          rows: data.recentWinners.map(w => [
            fmtStr(w.customerName),
            fmtStr(w.schemeName),
            w.wonCycleNo == null ? '—' : Number(w.wonCycleNo),
            fmtStr(w.redemptionType),
            w.entitlementValue == null ? '—' : fmtNum(w.entitlementValue),
            w.redeemedValue == null ? '—' : fmtNum(w.redeemedValue),
            w.remainingBalance == null ? '—' : fmtNum(w.remainingBalance),
          ]),
        },
      ],
    }
  }

  if (report === 'app-orders') {
    const data = await getAppActivityMonitor(ctx.companyId, filters, ctx)
    return {
      title: 'App Orders Report',
      subtitle: `Period: ${from} to ${to}`,
      sections: [
        {
          title: 'App Orders',
          headers: ['Order #', 'Branch', 'Customer', 'Phone', 'Status', 'Payment Status', 'Method', 'Total', 'Date'],
          rows: data.recentAppOrders.map(o => [
            fmtStr(o.order_number),
            fmtStr(o.branch_name),
            fmtStr(o.customer_name),
            fmtStr(o.customer_phone),
            fmtStr(o.status),
            fmtStr(o.payment_status),
            fmtStr(o.payment_method),
            fmtNum(o.total_amount),
            fmtDate(o.created_at),
          ]),
        },
      ],
    }
  }

  // customer-statement
  const customerId = q.get('customerId')?.trim()
  if (!customerId) throw new ManagementError('customerId is required for customer-statement export')
  const stmtFilters = {
    ...filters,
    from: query.get('from') || undefined,
    to: query.get('to') || undefined,
  }
  const stmt = await getCustomerStatement(ctx.companyId, customerId, stmtFilters, ctx)
  return {
    title: `Customer Statement: ${stmt.customer.name ?? customerId}`,
    subtitle: `Phone: ${stmt.customer.phone ?? '—'} | Closing Balance: ${stmt.summary.closingBalance.toFixed(2)}`,
    sections: [
      {
        title: 'Ledger',
        headers: ['Date', 'Type', 'Reference', 'Description', 'Debit', 'Credit', 'Balance'],
        rows: stmt.entries.map(e => [
          fmtDate(e.date),
          fmtStr(e.type),
          fmtStr(e.reference),
          fmtStr(e.description),
          fmtNum(e.debit),
          fmtNum(e.credit),
          fmtNum(e.runningBalance),
        ]),
      },
    ],
  }
}

async function renderXlsx(title: string, subtitle: string, sections: ExportSection[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'POS ERP Management'
  workbook.created = new Date()

  for (const sec of sections) {
    const sheet = workbook.addWorksheet(sec.title.slice(0, 31) || 'Report')
    sheet.addRow([title])
    sheet.addRow([subtitle])
    sheet.addRow([])
    const headerRow = sheet.addRow(sec.headers)
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } }

    for (const row of sec.rows) {
      sheet.addRow(row.map(v => (v === undefined ? '' : v)))
    }

    sec.headers.forEach((h, idx) => {
      const col = sheet.getColumn(idx + 1)
      let maxLen = h.length
      for (const r of sec.rows) {
        const len = String(r[idx] ?? '').length
        if (len > maxLen) maxLen = len
      }
      col.width = Math.min(42, Math.max(12, maxLen + 4))
    })
  }

  const raw = await workbook.xlsx.writeBuffer()
  return Buffer.from(raw)
}

async function renderPdf(title: string, subtitle: string, sections: ExportSection[]): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ margin: 36, size: 'A4', layout: 'landscape' })
    const chunks: Buffer[] = []
    doc.on('data', chunk => chunks.push(Buffer.from(chunk)))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)

    doc.fontSize(16).fillColor('#0F172A').text(title)
    doc.fontSize(9).fillColor('#475569').text(subtitle)
    doc.moveDown(0.75)

    const usableWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right

    for (const sec of sections) {
      if (doc.y > doc.page.height - 90) doc.addPage()
      doc.fontSize(11).fillColor('#1E293B').text(sec.title)
      doc.moveDown(0.3)

      const colCount = Math.max(1, sec.headers.length)
      const colW = usableWidth / colCount

      const drawRow = (cells: string[], isHeader: boolean) => {
        if (doc.y > doc.page.height - 50) {
          doc.addPage()
        }
        const y = doc.y
        if (isHeader) {
          doc.rect(doc.page.margins.left, y - 2, usableWidth, 16).fill('#1E293B')
          doc.fillColor('#FFFFFF').fontSize(8)
        } else {
          doc.fillColor('#0F172A').fontSize(8)
        }
        cells.forEach((cell, i) => {
          doc.text(cell.slice(0, 40), doc.page.margins.left + i * colW + 3, y + 2, {
            width: colW - 6,
            height: 14,
            ellipsis: true,
          })
        })
        doc.y = y + 16
      }

      drawRow(sec.headers, true)
      if (!sec.rows.length) {
        drawRow(['No records found', ...Array(colCount - 1).fill('')], false)
      } else {
        for (const r of sec.rows.slice(0, 500)) {
          drawRow(r.map(v => (v == null ? '—' : String(v))), false)
        }
      }
      doc.moveDown(0.8)
    }

    doc.fontSize(8).fillColor('#64748B').text(`Generated ${new Date().toISOString()}`, { align: 'right' })
    doc.end()
  })
}

export async function exportManagementReport(
  ctx: ManagementContext,
  reportRaw: string,
  formatRaw: string,
  query: URLSearchParams
): Promise<{ buffer: Buffer; filename: string; contentType: string }> {
  const report = reportRaw as ExportReport
  const format = formatRaw as ExportFormat
  if (!VALID_REPORTS.has(report)) {
    throw new ManagementError('Unsupported export report')
  }
  if (format !== 'xlsx' && format !== 'pdf') {
    throw new ManagementError('Unsupported export format; use xlsx or pdf')
  }

  const { title, subtitle, sections } = await buildReportData(ctx, report, query)
  const dateTag = new Date().toISOString().slice(0, 10)
  const filename = `${report}-${dateTag}.${format}`

  if (format === 'xlsx') {
    return {
      buffer: await renderXlsx(title, subtitle, sections),
      filename,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }
  }

  return {
    buffer: await renderPdf(title, subtitle, sections),
    filename,
    contentType: 'application/pdf',
  }
}
