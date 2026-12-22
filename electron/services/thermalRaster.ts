import { BrowserWindow, app } from 'electron'
import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import { rasterReceipt, type ReceiptProfile } from './receiptEscPos'

/**
 * Renders the thermal bill HTML at the printer's dot width and returns it as
 * ESC/POS raster bytes (GS v 0) ending with feed and cut. Used when the bill
 * holds text the printer font cannot draw, such as Tamil.
 */
export async function renderHtmlRaster(html: string, profile: ReceiptProfile): Promise<Buffer> {
  const tmpPath = path.join(app.getPath('temp'), `receipt-${randomUUID()}.html`)
  fs.writeFileSync(tmpPath, html, 'utf-8')
  const cssWidth = profile.paperWidth === '58mm' ? 181 : 272
  const zoom = profile.dotsPerLine / cssWidth
  const win = new BrowserWindow({ width: profile.dotsPerLine, height: 400, show: false, useContentSize: true,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, javascript: true } })
  try {
    // A hidden window's first navigation is sometimes stopped; retry once.
    try { await win.loadFile(tmpPath) } catch { await new Promise(resolve => setTimeout(resolve, 100)); await win.loadFile(tmpPath) }
    await win.webContents.executeJavaScript(`for(const el of [document.documentElement,document.body]){el.style.width='${cssWidth}px';el.style.margin='0';el.style.background='#fff';el.style.overflow='hidden'};document.querySelectorAll('.page').forEach(p=>{p.style.width='${cssWidth}px';p.style.margin='0'});document.documentElement.style.zoom='${zoom}';document.fonts?document.fonts.ready.then(()=>1):1`)
    const cssHeight = Number(await win.webContents.executeJavaScript('Math.ceil(document.documentElement.getBoundingClientRect().height)'))
    const height = Math.max(1, Math.min(16000, Math.ceil(cssHeight)))
    win.setContentSize(profile.dotsPerLine, height)
    await new Promise(resolve => setTimeout(resolve, 150))
    const captured = await win.webContents.capturePage({ x: 0, y: 0, width: profile.dotsPerLine, height })
    // Display scaling (125%, 150%) makes the capture wider than the head; scale back to exact dots.
    const image = captured.getSize().width === profile.dotsPerLine ? captured : captured.resize({ width: profile.dotsPerLine, quality: 'best' })
    const size = image.getSize()
    return rasterReceipt(image.toBitmap(), size.width, size.height, profile, 'bgra')
  } finally {
    win.destroy()
    try { fs.unlinkSync(tmpPath) } catch { /* ignore */ }
  }
}
