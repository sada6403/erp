// M7: the membership-fee receipt text, the ESC/POS bytes, the Bluetooth printing fallbacks, and the error wording for the payment gate.
import type { RegistrationReceipt } from '@contracts/memberRegistration';
import { buildMembershipReceiptText, RECEIPT_WIDTH } from '@/features/agent/receipt';
import { receiptToEscPos, toAscii } from '@/features/agent/escpos';
import { PermissionsAndroid } from 'react-native';
import { createBtTransport, registerBluetoothPrinter, toBase64 } from '@/features/agent/btTransport';
import { isPrinterAvailable, orderPrinters, PrinterBluetoothOffError, PrinterPermissionError, printReceiptText, registerPrinterTransport } from '@/features/agent/thermalPrinter';
import en from '@/i18n/en.json';
import ta from '@/i18n/ta.json';
import si from '@/i18n/si.json';

const receipt = (over: Partial<RegistrationReceipt> = {}): RegistrationReceipt => ({
  receipt_number: 'MF-00007', issued_at: '2026-12-25T10:05:00.000Z', company_name: 'Fake Shop', branch_name: 'Colombo Main', customer_name: 'Fake Customer',
  member_no: 'NP-12', scheme_name: 'Gold Saver', fee_amount: 2000, cycle_no: 1, frequency: 'monthly', agent_name: 'Fake Agent', agent_code: 'MAIN-01', collected_by: 'Fake Agent', ...over,
});

describe('first contribution receipt', () => {
  it('shows company, branch, receipt no, customer, user id, scheme, agent, the first contribution (cycle and period), and fits 58mm paper', () => {
    const text = buildMembershipReceiptText(receipt(), { phone: '0112345678', tin: 'TIN-1' });
    for (const s of ['FAKE SHOP', 'Colombo Main', 'Tel: 0112345678', 'Reg: TIN-1', 'FIRST CONTRIBUTION RECEIPT', 'MF-00007', 'Fake Customer', 'User ID   : NP-12', 'Gold Saver', 'Fake Agent (MAIN-01)', 'Cycle 1 (monthly)', 'First contribution', 'Rs  2,000', 'PAID - CASH RECEIVED']) expect(text).toContain(s);
    expect(buildMembershipReceiptText(receipt({ cycle_no: 1, frequency: 'weekly', fee_amount: 500 }))).toContain('Cycle 1 (weekly)');
    expect(text).toContain('2026-12-25  03:35 PM'); // Sri Lanka time, whatever the phone's timezone is
    expect(Math.max(...text.split('\n').map((l) => l.length))).toBeLessThanOrEqual(RECEIPT_WIDTH);
  });
  it('a zero-amount scheme prints no "paid in cash" line and says no first payment is due', () => {
    const text = buildMembershipReceiptText(receipt({ fee_amount: 0 }));
    expect(text).toContain('NO FIRST PAYMENT DUE');
    expect(text).not.toContain('PAID - CASH RECEIVED');
    expect(text).not.toContain('Paid in cash');
  });
  it('never contains a password, and leaves the user id out when the customer already had an account without one', () => {
    expect(buildMembershipReceiptText(receipt())).not.toMatch(/password/i);
    expect(buildMembershipReceiptText(receipt({ member_no: null }))).not.toContain('User ID');
  });
});

describe('ESC/POS bytes', () => {
  it('start with ESC @, carry the text as ASCII, feed, and end with a partial cut; non-ASCII becomes ?', () => {
    const b = receiptToEscPos('Total Rs 1,000\nThank you');
    expect(Array.from(b.slice(0, 2))).toEqual([0x1b, 0x40]);
    expect(String.fromCharCode(...b.slice(2, 16))).toBe('Total Rs 1,000');
    expect(Array.from(b.slice(-4))).toEqual([0x1d, 0x56, 0x42, 0x00]);
    expect(String.fromCharCode(...toAscii('Café ₹'))).toBe('Caf? ?');
    expect(receiptToEscPos('x', { cut: false, feed: 0 }).length).toBe(2 + 1 + 1);
  });
});

describe('Bluetooth printing', () => {
  afterEach(() => registerPrinterTransport(null));
  it('without a printer module nothing is sent and the outcome says so (the PDF share still works)', async () => {
    expect(isPrinterAvailable()).toBe(false);
    expect(await printReceiptText('x')).toBe('no_module');
  });
  it('prints on the paired printer; remembers it; reports no printer / a failure', async () => {
    const sent: Array<{ to: string; n: number }> = [];
    registerPrinterTransport({ paired: async () => [{ name: 'P1', address: 'AA' }, { name: 'P2', address: 'BB' }], send: async (to, bytes) => { sent.push({ to, n: bytes.length }); } });
    expect(await printReceiptText('hello')).toBe('printed');
    expect(sent).toEqual([{ to: 'AA', n: receiptToEscPos('hello').length }]);
    registerPrinterTransport({ paired: async () => [], send: async () => undefined });
    expect(await printReceiptText('hello')).toBe('no_printer');
    registerPrinterTransport({ paired: async () => [{ name: 'P', address: 'A' }], send: async () => { throw new Error('off'); } });
    expect(await printReceiptText('hello')).toBe('failed');
  });
});

describe('Bluetooth printer module', () => {
  afterEach(() => { registerPrinterTransport(null); jest.restoreAllMocks(); });
  it('prefers the last used printer, then printer-class devices, headsets last; tries up to 3 devices', async () => {
    const list = [{ name: 'Headset', address: 'H' }, { name: 'RPP02', address: 'P', isPrinter: true }, { name: 'Other', address: 'O' }];
    expect(orderPrinters(list, null).map((x) => x.address)).toEqual(['P', 'H', 'O']);
    expect(orderPrinters(list, 'O').map((x) => x.address)).toEqual(['O', 'P', 'H']);
    const tried: string[] = [];
    registerPrinterTransport({ paired: async () => list, send: async (to) => { tried.push(to); if (to === 'P') throw new Error('out of range'); } });
    expect(await printReceiptText('x')).toBe('printed');
    expect(tried).toEqual(['P', 'H']); // the printer failed, the next paired device was tried
    tried.length = 0;
    expect(await printReceiptText('x')).toBe('printed');
    expect(tried).toEqual(['H']); // remembers what worked
  });
  it('reports a refused Bluetooth permission instead of a generic failure', async () => {
    registerPrinterTransport({ paired: async () => [{ name: 'P', address: 'A' }], send: async () => { throw new PrinterPermissionError(); } });
    expect(await printReceiptText('x')).toBe('no_permission');
    registerPrinterTransport({ paired: async () => { throw new PrinterPermissionError(); }, send: async () => undefined });
    expect(await printReceiptText('x')).toBe('no_permission');
  });
  it('reports Bluetooth switched off, and does not try every device for it', async () => {
    let calls = 0;
    registerPrinterTransport({ paired: async () => [{ name: 'A', address: 'A' }, { name: 'B', address: 'B' }], send: async () => { calls += 1; throw new PrinterBluetoothOffError(); } });
    expect(await printReceiptText('x')).toBe('bt_off');
    expect(calls).toBe(1);
    registerPrinterTransport({ paired: async () => { throw new PrinterBluetoothOffError(); }, send: async () => undefined });
    expect(await printReceiptText('x')).toBe('bt_off');
  });
  it('a native BLUETOOTH_OFF error maps to the bt_off outcome', async () => {
    const native = { pairedDevices: async () => { throw Object.assign(new Error('off'), { code: 'BLUETOOTH_OFF' }); }, send: async () => undefined };
    registerPrinterTransport(createBtTransport(native, 28));
    expect(await printReceiptText('x')).toBe('bt_off');
  });
  it('base64 of the ESC/POS bytes matches the platform encoder', () => {
    for (const len of [0, 1, 2, 3, 4, 5, 255]) {
      const b = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 11) & 255);
      expect(toBase64(b)).toBe(Buffer.from(b).toString('base64'));
    }
  });
  it('Android 12+ asks for BLUETOOTH_CONNECT when printing and stops cleanly if refused; older Android never asks', async () => {
    const native = { pairedDevices: jest.fn(async () => [{ name: 'P', address: 'A', isPrinter: true }]), send: jest.fn(async () => undefined) };
    const check = jest.spyOn(PermissionsAndroid, 'check').mockResolvedValue(false);
    const request = jest.spyOn(PermissionsAndroid, 'request').mockResolvedValue('denied');
    const denied = createBtTransport(native, 33);
    await expect(denied.paired()).rejects.toBeInstanceOf(PrinterPermissionError);
    expect(request).toHaveBeenCalledWith('android.permission.BLUETOOTH_CONNECT');
    expect(native.pairedDevices).not.toHaveBeenCalled();
    request.mockResolvedValue('granted');
    const ok = createBtTransport(native, 33);
    expect(await ok.paired()).toHaveLength(1);
    await ok.send('A', new Uint8Array([27, 64]));
    expect(native.send).toHaveBeenCalledWith('A', toBase64(new Uint8Array([27, 64])));
    request.mockClear(); check.mockClear();
    await createBtTransport(native, 30).paired(); // Android 11: BLUETOOTH is an install-time permission
    expect(check).not.toHaveBeenCalled(); expect(request).not.toHaveBeenCalled();
  });
  it('a native NO_PERMISSION error is reported as a permission problem', async () => {
    const native = { pairedDevices: async () => { throw Object.assign(new Error('x'), { code: 'NO_PERMISSION' }); }, send: async () => undefined };
    await expect(createBtTransport(native, 28).paired()).rejects.toBeInstanceOf(PrinterPermissionError);
  });
  it('the native module and transport are not registered off Android / without the module (PDF share only)', () => {
    registerBluetoothPrinter();
    expect(isPrinterAvailable()).toBe(false);
  });
});

describe('wording', () => {
  it('the payment gate and fee-changed errors, the registration screen and the print messages exist in all three languages', () => {
    for (const l of [en, ta, si] as Array<Record<string, any>>) {
      expect(l.errors.PAYMENT_NOT_COLLECTED).toBeTruthy(); expect(l.errors.FEE_CHANGED).toBeTruthy(); expect(l.errors.ACCOUNT_EXISTS).toBeTruthy();
      for (const k of ['existsTitle', 'existsBody', 'existsConfirm', 'existsCancel']) expect(l.reg[k]).toBeTruthy();
      for (const k of ['title', 'tickFirst', 'collected', 'submit', 'doneTitle', 'receipt', 'notes']) expect(l.reg[k]).toBeTruthy();
      for (const k of ['printNoModule', 'printNoPaired', 'printNoPermission', 'printBtOff', 'printFailed']) expect(l.bill[k]).toBeTruthy();
    }
    expect((en as any).reg.collected).toContain('{{amount}}');
  });
});
