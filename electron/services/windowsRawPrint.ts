import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { randomUUID } from 'crypto'

// Sends bytes to a Windows print queue as a RAW job (ESC/POS for a thermal
// printer). Needed for printers installed with the "Generic / Text Only"
// driver, which drops the image Chromium renders, so nothing prints.
// Printer name and file path go in environment variables, never into the script.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PosRawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool OpenPrinter(string name, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] public static extern int StartDocPrinter(IntPtr h, int level, DOCINFO di);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool WritePrinter(IntPtr h, byte[] b, int n, out int w);
  public static void Send(string printer, byte[] bytes) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Exception("Cannot open printer " + printer + " (" + Marshal.GetLastWin32Error() + ")");
    try {
      var di = new DOCINFO { pDocName = "POS Bill", pDataType = "RAW" };
      if (StartDocPrinter(h, 1, di) == 0) throw new Exception("Printer refused the job (" + Marshal.GetLastWin32Error() + ")");
      try {
        StartPagePrinter(h);
        int written;
        if (!WritePrinter(h, bytes, bytes.Length, out written) || written != bytes.Length) throw new Exception("Printer did not accept the bill (" + Marshal.GetLastWin32Error() + ")");
        EndPagePrinter(h);
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
'@
[PosRawPrint]::Send($env:POS_PRINTER_NAME, [System.IO.File]::ReadAllBytes($env:POS_PRINT_FILE))
`

export function sendRawToWindowsPrinter(printerName: string, bytes: Buffer): Promise<{ success: boolean; error?: string }> {
  if (process.platform !== 'win32') return Promise.resolve({ success: false, error: 'Windows printer queues are available only on Windows' })
  const file = path.join(os.tmpdir(), `pos-bill-${randomUUID()}.bin`)
  fs.writeFileSync(file, bytes)
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], {
      windowsHide: true, timeout: 20000,
      env: { ...process.env, POS_PRINTER_NAME: printerName, POS_PRINT_FILE: file },
    }, (error, _stdout, stderr) => {
      try { fs.unlinkSync(file) } catch { /* ignore */ }
      if (!error) return resolve({ success: true })
      const reason = String(stderr || error.message).split(/\r?\n/).find(line => /Exception|Cannot|refused|accept/.test(line)) || error.message
      resolve({ success: false, error: `Printer "${printerName}": ${reason.replace(/^.*?:\s*"?/, '').replace(/"\s*$/, '').trim()}` })
    })
  })
}

const VIRTUAL = /pdf|xps|onenote|fax|send to|document writer|anydesk|snagit/i
/** Text-only drivers cannot print Chromium's rendered page; send ESC/POS instead. */
export const isTextOnlyPrinter = (name: string) => /generic\s*\/?\s*text\s*only/i.test(name)
export const isThermalLookingPrinter = (name: string) => /pos|thermal|receipt|tm-|xp-|80\s*mm|58\s*mm|rongta|epson|xprinter|bixolon|citizen|star|sewoo|posiflex|hprt|gprinter/i.test(name)

/** Picks a real receipt printer when nothing is assigned; never a PDF/XPS/Fax queue. */
export function pickReceiptPrinter(printers: { name: string; isDefault?: boolean }[]): string | undefined {
  const real = printers.filter(p => p.name && !VIRTUAL.test(p.name))
  return (real.find(p => isThermalLookingPrinter(p.name) && !isTextOnlyPrinter(p.name))
    || real.find(p => isTextOnlyPrinter(p.name))
    || real.find(p => p.isDefault))?.name
}
