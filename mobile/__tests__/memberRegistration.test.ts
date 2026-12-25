// M7: the membership-fee receipt text, the ESC/POS bytes, the Bluetooth printing fallbacks, and the error wording for the payment gate.
import type { RegistrationReceipt } from '@contracts/memberRegistration';
import { buildMembershipReceiptText, RECEIPT_WIDTH } from '@/features/agent/receipt';
import { receiptToEscPos, toAscii } from '@/features/agent/escpos';
import { isPrinterAvailable, printReceiptText, registerPrinterTransport } from '@/features/agent/thermalPrinter';
import en from '@/i18n/en.json';
import ta from '@/i18n/ta.json';
import si from '@/i18n/si.json';

const receipt = (over: Partial<RegistrationReceipt> = {}): RegistrationReceipt => ({
  receipt_number: 'MF-00007', issued_at: '2026-12-25T10:05:00.000Z', company_name: 'Fake Shop', branch_name: 'Colombo Main', customer_name: 'Fake Customer',
  member_no: 'NP-12', scheme_name: 'Gold Saver', fee_amount: 1000, agent_name: 'Fake Agent', agent_code: 'MAIN-01', collected_by: 'Fake Agent', ...over,
});

describe('membership fee receipt', () => {
  it('shows company, branch, receipt no, customer, user id, scheme, agent, the fee, and fits 58mm paper', () => {
    const text = buildMembershipReceiptText(receipt(), { phone: '0112345678', tin: 'TIN-1' });
    for (const s of ['FAKE SHOP', 'Colombo Main', 'Tel: 0112345678', 'Reg: TIN-1', 'MEMBERSHIP FEE RECEIPT', 'MF-00007', 'Fake Customer', 'User ID   : NP-12', 'Gold Saver', 'Fake Agent (MAIN-01)', 'Membership fee', 'Rs  1,000', 'PAID - CASH RECEIVED']) expect(text).toContain(s);
    expect(text).toContain('2026-12-25  03:35 PM'); // Sri Lanka time, whatever the phone's timezone is
    expect(Math.max(...text.split('\n').map((l) => l.length))).toBeLessThanOrEqual(RECEIPT_WIDTH);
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

describe('wording', () => {
  it('the payment gate and fee-changed errors, the registration screen and the print messages exist in all three languages', () => {
    for (const l of [en, ta, si] as Array<Record<string, any>>) {
      expect(l.errors.PAYMENT_NOT_COLLECTED).toBeTruthy(); expect(l.errors.FEE_CHANGED).toBeTruthy();
      for (const k of ['title', 'tickFirst', 'collected', 'submit', 'doneTitle', 'receipt', 'notes']) expect(l.reg[k]).toBeTruthy();
      for (const k of ['printNoModule', 'printNoPaired', 'printFailed']) expect(l.bill[k]).toBeTruthy();
    }
    expect((en as any).reg.collected).toContain('{{amount}}');
  });
});
