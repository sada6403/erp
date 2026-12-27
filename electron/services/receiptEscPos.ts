// Pure ESC/POS receipt building: printer profile, column layout, feed and cut,
// and the raster (image) encoding used for text the printer cannot draw (Tamil).
// No Electron imports, so every rule here is unit-testable.

export type PaperWidth = '58mm' | '80mm'
export type CutMode = 'partial' | 'full' | 'none'
export type RenderMode = 'auto' | 'text' | 'image'

export interface ReceiptProfile {
  paperWidth: PaperWidth
  /** Font A characters per line: usually 48 on 80mm and 32 on 58mm (some 80mm models: 42). */
  charsPerLine: number
  /** Lines fed after the last printed line so the cutter clears the content. */
  feedLines: number
  cutMode: CutMode
  renderMode: RenderMode
  /** Printable dots across the head: 576 (80mm) or 384 (58mm) at 203 dpi. */
  dotsPerLine: number
}

const clampInt = (value: unknown, min: number, max: number, fallback: number) => {
  const n = Math.trunc(Number(value))
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback
}

/** Missing or invalid values fall back to safe defaults for the paper width. */
export function receiptProfile(input: {
  paper_width?: unknown; paper_size?: unknown; chars_per_line?: unknown; feed_lines?: unknown
  cut_mode?: unknown; render_mode?: unknown
} = {}, fallbackPaper: string = '80mm'): ReceiptProfile {
  const raw = String(input.paper_width || input.paper_size || fallbackPaper)
  const paperWidth: PaperWidth = raw === '58mm' ? '58mm' : '80mm'
  const narrow = paperWidth === '58mm'
  return {
    paperWidth,
    charsPerLine: clampInt(input.chars_per_line, 24, 64, narrow ? 32 : 48),
    feedLines: clampInt(input.feed_lines, 0, 12, 4),
    cutMode: (['partial', 'full', 'none'] as const).includes(input.cut_mode as CutMode) ? input.cut_mode as CutMode : 'partial',
    renderMode: (['auto', 'text', 'image'] as const).includes(input.render_mode as RenderMode) ? input.render_mode as RenderMode : 'auto',
    dotsPerLine: narrow ? 384 : 576,
  }
}

const ESC = 0x1B
const GS = 0x1D
export const cmd = {
  init: () => Buffer.from([ESC, 0x40]),
  align: (n: 0 | 1 | 2) => Buffer.from([ESC, 0x61, n]),
  bold: (on: boolean) => Buffer.from([ESC, 0x45, on ? 1 : 0]),
  size: (w: number, h: number) => Buffer.from([GS, 0x21, ((Math.max(0, Math.min(7, w))) << 4) | Math.max(0, Math.min(7, h))]),
  /** ESC d n: print the buffer and feed n lines. */
  feed: (lines: number) => Buffer.from([ESC, 0x64, Math.max(0, Math.min(255, lines))]),
}

/**
 * Feed then cut, as the very last bytes of a job. GS V 65/66 n feeds n dots
 * past the cutter before cutting, so the last line is never cut through.
 */
export function feedAndCut(profile: ReceiptProfile): Buffer {
  const feed = cmd.feed(profile.feedLines)
  if (profile.cutMode === 'none') return feed
  return Buffer.concat([feed, Buffer.from([GS, 0x56, profile.cutMode === 'full' ? 65 : 66, 0])])
}

/** True when the text needs glyphs outside printable ASCII (for example Tamil). */
export const needsUnicode = (text: string) => /[^\x20-\x7E\r\n\t]/.test(text)
const ascii = (s: string) => s.replace(/[^\x20-\x7E]/g, '')

/** Word-wrap to the line width; a word longer than the line is split. */
export function wrap(text: string, width: number): string[] {
  const out: string[] = []
  for (const para of ascii(text).split(/\s*\n\s*/)) {
    let line = ''
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (word.length > width) {
        if (line) { out.push(line); line = '' }
        out.push(word.slice(0, width)); word = word.slice(width)
      }
      if (!word) continue
      if (!line) line = word
      else if (line.length + 1 + word.length <= width) line += ' ' + word
      else { out.push(line); line = word }
    }
    if (line) out.push(line)
  }
  return out.length ? out : ['']
}

/** Left text and right value on one line, never longer than the width. */
export function columns(left: string, right: string, width: number): string[] {
  const r = ascii(right).slice(0, width)
  const room = width - r.length - 1
  if (room < 4) return [...wrap(left, width), r.padStart(width)]
  const indent = /^ */.exec(left)![0].slice(0, Math.max(0, room - 4))
  const lines = wrap(left.trim(), room - indent.length).map(line => indent + line)
  const last = lines.pop()!
  return [...lines, last + ' '.repeat(width - last.length - r.length) + r]
}

export interface ReceiptPayload {
  invoice_number: string; invoice_date?: string; cashier_name?: string; customer_name?: string
  items: { product_name: string; quantity: number; unit_price: number; line_total: number; discount_amount?: number; unit?: string }[]
  subtotal: number; discount_amount: number; tax_amount: number; total_amount: number
  paid_amount?: number; change_amount?: number; payment_method?: string; due_amount?: number
}

/** The receipt as plain lines of exactly charsPerLine or fewer characters. */
export function receiptLines(payload: ReceiptPayload, settings: Record<string, unknown>, width: number) {
  const currency = String(settings.currency_symbol || 'Rs.')
  const money = (n: unknown) => `${currency}${Number(n || 0).toFixed(2)}`
  const qty = (n: unknown) => { const v = Number(n || 0); return Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, '') }
  const rule = '-'.repeat(width)
  const header: { text: string; big?: boolean }[] = [
    ...wrap(String(settings.company_name || 'Nature Plantation'), Math.floor(width / 2)).map(text => ({ text, big: true })),
    ...(settings.company_address ? wrap(String(settings.company_address), width) : []).map(text => ({ text })),
    ...(settings.company_phone ? wrap(String(settings.company_phone), width) : []).map(text => ({ text })),
  ]
  const body: { text: string; bold?: boolean }[] = []
  const add = (lines: string[], bold = false) => lines.forEach(text => body.push({ text, bold }))
  add([rule])
  add(columns('Bill', String(payload.invoice_number || ''), width))
  if (payload.invoice_date) add(columns('Date', String(payload.invoice_date), width))
  if (payload.cashier_name) add(columns('Cashier', String(payload.cashier_name), width))
  if (payload.customer_name && payload.customer_name !== 'Walk-in') add(columns('Customer', String(payload.customer_name), width))
  add([rule])
  for (const item of payload.items || []) {
    add(wrap(String(item.product_name || ''), width))
    add(columns(`  ${qty(item.quantity)}${item.unit ? ' ' + item.unit : ''} x ${money(item.unit_price)}`, money(item.line_total), width))
    if (Number(item.discount_amount) > 0) add(columns('  Discount', '-' + money(item.discount_amount), width))
  }
  add([rule])
  add(columns('Subtotal', money(payload.subtotal), width))
  if (Number(payload.discount_amount) > 0) add(columns('Discount', '-' + money(payload.discount_amount), width))
  if (Number(payload.tax_amount) > 0) add(columns('Tax', money(payload.tax_amount), width))
  add(columns('TOTAL', money(payload.total_amount), width), true)
  if (Number(payload.paid_amount) > 0) add(columns(`Paid (${String(payload.payment_method || 'cash').replace(/_/g, ' ')})`, money(payload.paid_amount), width))
  if (Number(payload.change_amount) > 0) add(columns('Change', money(payload.change_amount), width))
  if (Number(payload.due_amount) > 0) add(columns('Balance due', money(payload.due_amount), width), true)
  add([rule])
  const footer = wrap(String(settings.invoice_thermal_footer_message || 'Thank you for shopping with us!'), width)
  return { header, body, footer }
}

/** Text-mode receipt. Content first, feed and cut strictly last. */
export function buildTextReceipt(payload: ReceiptPayload, settings: Record<string, unknown>, profile: ReceiptProfile): Buffer {
  // One column spare: a completely full line makes the printer wrap by itself,
  // and the line end would then add a blank line.
  const { header, body, footer } = receiptLines(payload, settings, profile.charsPerLine - 1)
  // Line end is ESC d 1 (print and feed one line), not LF: some printers in
  // the field ignore LF, which ran every line of the bill together.
  const line = (s: string) => Buffer.concat([Buffer.from(s.replace(/\s+$/, ''), 'ascii'), cmd.feed(1)])
  const parts: Buffer[] = [cmd.init(), cmd.align(1), cmd.bold(true)]
  for (const h of header) parts.push(cmd.size(h.big ? 1 : 0, h.big ? 1 : 0), line(h.text))
  parts.push(cmd.size(0, 0), cmd.bold(false), cmd.align(0))
  for (const b of body) parts.push(...(b.bold ? [cmd.bold(true), line(b.text), cmd.bold(false)] : [line(b.text)]))
  parts.push(cmd.align(1), ...footer.map(line), cmd.align(0))
  parts.push(feedAndCut(profile))
  return Buffer.concat(parts)
}

/**
 * Raster image (GS v 0) from 32-bit pixels, sent in bands so printers with a
 * small buffer do not drop data. Dark pixels print. Width is cropped/padded to
 * the printable dots so the image is never wider than the head.
 */
export function rasterReceipt(pixels: Uint8Array | Buffer, width: number, height: number, profile: ReceiptProfile, order: 'bgra' | 'rgba' = 'bgra'): Buffer {
  const dots = profile.dotsPerLine
  const bytesPerRow = dots / 8
  const rIndex = order === 'bgra' ? 2 : 0, bIndex = order === 'bgra' ? 0 : 2
  // Trim trailing white rows: no blank paper after the content.
  let last = height - 1
  const dark = (x: number, y: number) => {
    const i = (y * width + x) * 4
    if (pixels[i + 3] < 128) return false
    return 0.299 * pixels[i + rIndex] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + bIndex] < 150
  }
  const rowHasInk = (y: number) => { for (let x = 0; x < Math.min(width, dots); x++) if (dark(x, y)) return true; return false }
  while (last > 0 && !rowHasInk(last)) last--
  const rows = last + 1
  const parts: Buffer[] = [cmd.init(), cmd.align(0)]
  const band = 128
  for (let top = 0; top < rows; top += band) {
    const h = Math.min(band, rows - top)
    const data = Buffer.alloc(bytesPerRow * h)
    for (let y = 0; y < h; y++) for (let x = 0; x < Math.min(width, dots); x++) {
      if (dark(x, top + y)) data[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7)
    }
    parts.push(Buffer.from([GS, 0x76, 0x30, 0, bytesPerRow & 0xFF, bytesPerRow >> 8, h & 0xFF, h >> 8]), data)
  }
  parts.push(feedAndCut(profile))
  return Buffer.concat(parts)
}

/** Same bill sent twice in a few seconds (auto print plus a key press) prints once. */
export class PrintDeduper {
  private recent = new Map<string, number>()
  constructor(private windowMs = 4000, private now = () => Date.now()) {}
  shouldPrint(key: string) {
    const t = this.now()
    for (const [k, at] of this.recent) if (t - at > this.windowMs) this.recent.delete(k)
    if (this.recent.has(key)) return false
    this.recent.set(key, t)
    return true
  }
}
