import { receiptToEscPos } from './escpos';

/**
 * Bluetooth thermal printing. The phone talks to the printer through a transport that the app registers at start-up (a Bluetooth Classic
 * serial module). No transport registered = the receipt can still be shared as a PDF; printing says so instead of failing silently.
 */
export interface BtPrinter { name: string; address: string; isPrinter?: boolean }
/** thrown by a transport when the phone's Bluetooth permission was refused */
export class PrinterPermissionError extends Error { constructor() { super('bluetooth permission denied'); this.name = 'PrinterPermissionError'; } }
/** thrown by a transport when Bluetooth is switched off on the phone */
export class PrinterBluetoothOffError extends Error { constructor() { super('bluetooth is off'); this.name = 'PrinterBluetoothOffError'; } }
export interface PrinterTransport {
  /** printers already paired in the phone's Bluetooth settings */
  paired(): Promise<BtPrinter[]>
  send(address: string, bytes: Uint8Array): Promise<void>
}
export type PrintOutcome = 'printed' | 'no_module' | 'no_printer' | 'no_permission' | 'bt_off' | 'failed';
const MAX_TRIES = 3;

let transport: PrinterTransport | null = null;
let lastAddress: string | null = null;
export function registerPrinterTransport(t: PrinterTransport | null): void { transport = t; lastAddress = null; }
export const isPrinterAvailable = (): boolean => transport !== null;

/** The printer used last first, then paired devices that are printers, then the rest (a headset is only tried after every printer failed). */
export function orderPrinters(list: BtPrinter[], last: string | null): BtPrinter[] {
  const rank = (p: BtPrinter) => (p.address === last ? 0 : p.isPrinter ? 1 : 2);
  return list.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p);
}

/** Print the receipt text on a paired printer: the one used last, else a paired printer; tries up to 3 devices before giving up. */
export async function printReceiptText(text: string): Promise<PrintOutcome> {
  if (!transport) return 'no_module';
  try {
    const list = await transport.paired();
    if (!list.length) return 'no_printer';
    const bytes = receiptToEscPos(text);
    for (const target of orderPrinters(list, lastAddress).slice(0, MAX_TRIES)) {
      try {
        await transport.send(target.address, bytes);
        lastAddress = target.address;
        return 'printed';
      } catch (e) {
        if (e instanceof PrinterPermissionError) return 'no_permission';
        if (e instanceof PrinterBluetoothOffError) return 'bt_off'; // the same for every device
        // try the next paired device
      }
    }
    return 'failed';
  } catch (e) {
    return e instanceof PrinterPermissionError ? 'no_permission' : e instanceof PrinterBluetoothOffError ? 'bt_off' : 'failed';
  }
}
