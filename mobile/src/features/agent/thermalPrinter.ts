import { receiptToEscPos } from './escpos';

/**
 * Bluetooth thermal printing. The phone talks to the printer through a transport that the app registers at start-up (a Bluetooth Classic
 * serial module). No transport registered = the receipt can still be shared as a PDF; printing says so instead of failing silently.
 */
export interface BtPrinter { name: string; address: string }
export interface PrinterTransport {
  /** printers already paired in the phone's Bluetooth settings */
  paired(): Promise<BtPrinter[]>
  send(address: string, bytes: Uint8Array): Promise<void>
}
export type PrintOutcome = 'printed' | 'no_module' | 'no_printer' | 'failed';

let transport: PrinterTransport | null = null;
let lastAddress: string | null = null;
export function registerPrinterTransport(t: PrinterTransport | null): void { transport = t; lastAddress = null; }
export const isPrinterAvailable = (): boolean => transport !== null;

/** Print the receipt text on the paired printer (the one used last, else the first paired one). */
export async function printReceiptText(text: string): Promise<PrintOutcome> {
  if (!transport) return 'no_module';
  try {
    const list = await transport.paired();
    const target = list.find((p) => p.address === lastAddress) ?? list[0];
    if (!target) return 'no_printer';
    await transport.send(target.address, receiptToEscPos(text));
    lastAddress = target.address;
    return 'printed';
  } catch {
    return 'failed';
  }
}
