import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

/** The native Bluetooth Classic printer module (Android only). null on iOS, in Expo Go / jest, or in a build made before it was added. */
export interface BtPrinterNative {
  pairedDevices(): Promise<{ name: string; address: string; isPrinter: boolean }[]>;
  send(address: string, base64: string): Promise<void>;
}
export const BtPrinter: BtPrinterNative | null = Platform.OS === 'android' ? requireOptionalNativeModule<BtPrinterNative>('BtPrinter') : null;
