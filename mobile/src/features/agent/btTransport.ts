import { PermissionsAndroid, Platform } from 'react-native';
import { BtPrinter } from '../../../modules/bt-printer';
import type { BtPrinterNative } from '../../../modules/bt-printer';
import { PrinterBluetoothOffError, PrinterPermissionError, registerPrinterTransport, type PrinterTransport } from './thermalPrinter';

const CONNECT = 'android.permission.BLUETOOTH_CONNECT' as const;

/** base64 of the bytes (the native call takes a string; Hermes has no Buffer) */
export function toBase64(bytes: Uint8Array): string {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += A[(n >> 18) & 63] + A[(n >> 12) & 63] + (i + 1 < bytes.length ? A[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? A[n & 63] : '=');
  }
  return out;
}

/** Android 12+ needs BLUETOOTH_CONNECT at runtime (asked when the agent taps Print). Older Android grants BLUETOOTH at install. */
async function ensurePermission(sdk: number | string): Promise<void> {
  if (Number(sdk) < 31) return;
  if (await PermissionsAndroid.check(CONNECT)) return;
  const r = await PermissionsAndroid.request(CONNECT);
  if (r !== PermissionsAndroid.RESULTS.GRANTED) throw new PrinterPermissionError();
}

export function createBtTransport(native: BtPrinterNative, sdk: number | string = Platform.Version): PrinterTransport {
  const wrap = async <T>(run: () => Promise<T>): Promise<T> => {
    await ensurePermission(sdk);
    try { return await run(); } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === 'NO_PERMISSION') throw new PrinterPermissionError();
      if (code === 'BLUETOOTH_OFF' || code === 'NO_BLUETOOTH') throw new PrinterBluetoothOffError();
      throw e;
    }
  };
  return {
    paired: () => wrap(() => native.pairedDevices()),
    send: (address, bytes) => wrap(() => native.send(address, toBase64(bytes))),
  };
}

/** Called once at start-up: on Android with the native module present the Print button talks to the paired thermal printer; elsewhere it stays PDF only. */
export function registerBluetoothPrinter(): void {
  if (Platform.OS === 'android' && BtPrinter) registerPrinterTransport(createBtTransport(BtPrinter));
}
