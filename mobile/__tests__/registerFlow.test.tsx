// M7 flow on the screen: Confirm only CHECKS and opens the First payment bill; the registration is created only when the bill is completed;
// the bill is then offered to print / share. The server calls are faked: what is asserted is WHEN each one happens and what it carries.
import React from 'react';
import { Pressable as MockPressable, Text as MockText, TextInput as MockTextInput, View as MockView } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { RegisterMemberResponse, RegistrationBillPreview } from '@contracts/memberRegistration';
import RegisterCustomerScreen from '../app/(agent)/register-customer';
import { AppApiError } from '@/api/client';
import { buildCheckBody, buildCompleteBody, billLine } from '@/features/agent/registrationFlow';
import { useRegistrationDraft } from '@/store/registrationDraftStore';

const mockCheck = jest.fn();
const mockRegister = jest.fn();
const mockToast = jest.fn();

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, string>) => (o?.amount ? `${k}|${o.amount}` : k) }) }));
jest.mock('expo-router', () => ({ useRouter: () => ({ back: jest.fn(), replace: jest.fn(), canGoBack: () => true }) }));
jest.mock('@/theme', () => ({ useTheme: () => ({ colors: { primary: '#0a0', surfaceBorder: '#ccc', warning: '#fa0', white: '#fff' } }), radii: { chip: 8 } }));
jest.mock('@/components/Shell', () => ({ Screen: ({ children }: any) => <MockView>{children}</MockView> }));
jest.mock('@/components/Text', () => ({ Text: ({ children }: any) => <MockText>{children}</MockText> }));
jest.mock('@/components/Button', () => ({ Button: ({ label, onPress, disabled }: any) => <MockPressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}><MockText>{label}</MockText></MockPressable> }));
jest.mock('@/components/ui', () => ({
  Card: ({ children }: any) => <MockView>{children}</MockView>, ErrorState: () => null, SkeletonList: () => null,
  Field: ({ label, value, onChangeText }: any) => <MockTextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} />,
}));
jest.mock('@/features/agent/components', () => ({ ReceiptModal: ({ visible, text }: any) => (visible ? <MockText testID="receipt-open">{text}</MockText> : null) }));
jest.mock('@/features/common/hooks', () => ({ useCompany: () => ({ phone: '0112345678', tin: null }) }));
jest.mock('@/features/smartbuy/hooks', () => ({ useOpenSchemes: () => ({ data: { items: [{ id: 'sch-1', name: 'Gold Saver', contribution_amount: 2000, frequency: 'monthly' }] }, isLoading: false, isError: false, isRefetching: false, refetch: jest.fn() }) }));
jest.mock('@/features/agent/hooks', () => ({
  useRegisterCheck: () => ({ mutateAsync: (b: unknown) => mockCheck(b), isPending: false }),
  useRegisterMember: () => ({ mutateAsync: (b: unknown) => mockRegister(b), isPending: false }),
}));
jest.mock('@/store/uiStore', () => ({ useUiStore: (sel: (s: any) => unknown) => sel({ showToast: mockToast }) }));
jest.mock('@/store/outboxStore', () => { let n = 0; return { uuid: () => `event-${++n}` }; });

const bill: RegistrationBillPreview = { preview: true, scheme_id: 'sch-1', scheme_name: 'Gold Saver', frequency: 'monthly', cycle_no: 1, amount: 2000, customer_name: 'Fake Customer', phone: '0771234567', company_name: 'Fake Shop', branch_name: 'Colombo', agent_name: 'Fake Agent', agent_code: 'AG1', already_completed: false };
const result = (): RegisterMemberResponse => ({ id: 'r1', created: true, member_id: 'm1', customer_id: 'c1', member_no: 'NP-9', login_created: true, invite_sms: 'queued', receipt_sms: 'queued',
  receipt: { receipt_number: 'MF-00001', issued_at: '2026-12-26T10:00:00.000Z', company_name: 'Fake Shop', branch_name: 'Colombo', customer_name: 'Fake Customer', member_no: 'NP-9', scheme_name: 'Gold Saver', fee_amount: 2000, cycle_no: 1, frequency: 'monthly', agent_name: 'Fake Agent', agent_code: 'AG1', collected_by: 'Fake Agent' } });

async function fillForm() {
  await fireEvent.changeText(screen.getByLabelText('joinReq.name'), 'Fake Customer');
  await fireEvent.changeText(screen.getByLabelText('joinReq.phone'), '0771234567');
}
const press = async (label: string) => { await fireEvent.press(screen.getByLabelText(label)); };

beforeEach(() => { useRegistrationDraft.getState().clear(); mockCheck.mockReset(); mockRegister.mockReset(); mockToast.mockReset(); mockCheck.mockResolvedValue(bill); mockRegister.mockResolvedValue(result()); });

describe('M7 registration flow', () => {
  it('Confirm only checks and opens the First payment bill; nothing is registered, and there is no payment tick on the form', async () => {
    await render(<RegisterCustomerScreen />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    await fillForm(); await press('reg.submit');
    await waitFor(() => expect(screen.getByText('reg.billTitle')).toBeTruthy());
    expect(mockCheck).toHaveBeenCalledTimes(1);
    expect(mockCheck.mock.calls[0][0]).not.toHaveProperty('payment_collected');
    expect(mockRegister).not.toHaveBeenCalled(); // nothing is created yet
    expect(screen.getByText('Gold Saver')).toBeTruthy(); expect(screen.getAllByText(/2,000/).length).toBeGreaterThan(0); // scheme + cycle 1 + the scheme's amount
    expect(screen.getByText('reg.billCycle')).toBeTruthy();
  });

  it('going back from the bill leaves nothing behind; the form keeps what was typed', async () => {
    await render(<RegisterCustomerScreen />);
    await fillForm(); await press('reg.submit');
    await waitFor(() => screen.getByText('reg.billTitle'));
    await press('reg.billBack');
    expect(screen.getByLabelText('joinReq.name').props.value).toBe('Fake Customer');
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('completing the bill is the registration: it carries payment_collected and the same attempt id, then the bill opens to print / share', async () => {
    await render(<RegisterCustomerScreen />);
    await fillForm(); await press('reg.submit');
    await waitFor(() => screen.getByText('reg.billTitle'));
    await press('reg.billComplete|Rs 2,000');
    await waitFor(() => expect(screen.getByTestId('receipt-open')).toBeTruthy());
    expect(mockRegister).toHaveBeenCalledTimes(1);
    const sent = mockRegister.mock.calls[0][0];
    expect(sent).toMatchObject({ payment_collected: true, scheme_id: 'sch-1', fee_amount: 2000, full_name: 'Fake Customer', client_event_id: mockCheck.mock.calls[0][0].client_event_id });
    expect(screen.getByTestId('receipt-open').props.children).toContain('FIRST CONTRIBUTION RECEIPT'); // the printable / shareable bill
  });

  it('a failed completion keeps the bill open and a retry reuses the same attempt id (no double registration)', async () => {
    mockRegister.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(result());
    await render(<RegisterCustomerScreen />);
    await fillForm(); await press('reg.submit');
    await waitFor(() => screen.getByText('reg.billTitle'));
    await press('reg.billComplete|Rs 2,000');
    await waitFor(() => expect(mockToast).toHaveBeenCalled());
    expect(screen.getByText('reg.billTitle')).toBeTruthy();
    await press('reg.billComplete|Rs 2,000');
    await waitFor(() => screen.getByTestId('receipt-open'));
    expect(mockRegister.mock.calls[1][0].client_event_id).toBe(mockRegister.mock.calls[0][0].client_event_id);
  });

  it('a number that already has an account asks for the confirmation BEFORE the bill opens', async () => {
    mockCheck.mockRejectedValueOnce(new AppApiError('ACCOUNT_EXISTS', 'exists', 409));
    await render(<RegisterCustomerScreen />);
    await fillForm(); await press('reg.submit');
    await waitFor(() => screen.getByText('reg.existsTitle'));
    expect(screen.queryByText('reg.billTitle')).toBeNull(); expect(mockRegister).not.toHaveBeenCalled();
    await press('reg.existsConfirm');
    await waitFor(() => screen.getByText('reg.billTitle'));
    expect(mockCheck.mock.calls[1][0]).toMatchObject({ confirm_existing_account: true });
    await press('reg.billComplete|Rs 2,000');
    await waitFor(() => screen.getByTestId('receipt-open'));
    expect(mockRegister.mock.calls[0][0]).toMatchObject({ confirm_existing_account: true, payment_collected: true });
  });
});

describe('flow helpers', () => {
  const form = { schemeId: 'sch-1', name: ' Fake ', phone: ' 0771234567 ', nic: '', address: '', notes: ' hi ', fee: 2000 };
  it('the check body never claims a payment; the complete body does, with the same attempt id', () => {
    expect(buildCheckBody(form, 'e1', false)).not.toHaveProperty('payment_collected');
    expect(buildCheckBody(form, 'e1', false)).toMatchObject({ client_event_id: 'e1', full_name: 'Fake', phone: '0771234567', notes: 'hi', nic_number: null, fee_amount: 2000 });
    expect(buildCompleteBody(form, 'e1', true)).toMatchObject({ client_event_id: 'e1', payment_collected: true, confirm_existing_account: true });
  });
  it('the bill line is the scheme, cycle 1 and the scheme amount', () => {
    expect(billLine(bill)).toEqual({ label: 'Gold Saver - cycle 1', period: 'month', amount: 2000 });
    expect(billLine({ ...bill, frequency: 'weekly' }).period).toBe('week');
  });
});
