// v1.2 "Add member": address is mandatory, NIC photos are optional, nothing asks for payment, and an unpaid member's card blinks red.
import React from 'react';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Pressable as MockPressable, Text as MockText, TextInput as MockTextInput, View as MockView } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AddMemberScreen from '../app/(agent)/add-member';
import { BlinkRed } from '@/components/BlinkRed';

const mockAdd = jest.fn();
const mockToast = jest.fn();
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
jest.mock('expo-router', () => ({ useRouter: () => ({ back: jest.fn(), replace: jest.fn(), canGoBack: () => true }), useLocalSearchParams: () => ({}) }));
jest.mock('@/features/agent/SchemeCard', () => ({ SchemeCard: ({ scheme, onPress }: any) => <MockPressable accessibilityRole="button" accessibilityLabel={`scheme-${scheme.id}`} onPress={onPress}><MockText>{scheme.name}</MockText></MockPressable> }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-screen-capture', () => ({ usePreventScreenCapture: () => undefined }));
jest.mock('@/theme', () => ({ useTheme: () => ({ colors: { primary: '#0a0', surfaceBorder: '#ccc', warning: '#fa0', white: '#fff', error: '#d00', container: '#eee', surface: '#fff' } }), radii: { chip: 8, lg: 16 } }));
jest.mock('@/components/Shell', () => ({ Screen: ({ children }: any) => <MockView>{children}</MockView> }));
jest.mock('@/components/Text', () => ({ Text: ({ children }: any) => <MockText>{children}</MockText> }));
jest.mock('@/components/launch', () => ({ Heading: ({ title }: any) => <MockText>{title}</MockText>, SectionLabel: ({ children }: any) => <MockText>{children}</MockText> }));
jest.mock('@/components/Button', () => ({ Button: ({ label, onPress }: any) => <MockPressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}><MockText>{label}</MockText></MockPressable> }));
jest.mock('@/components/ui', () => ({
  Card: ({ children }: any) => <MockView>{children}</MockView>, SkeletonList: () => null,
  Field: ({ label, value, onChangeText, error }: any) => <><MockTextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} />{error ? <MockText>{error}</MockText> : null}</>,
}));
jest.mock('@/features/agent/CredentialsFallback', () => ({ CredentialsFallback: () => <MockText>fallback</MockText> }));
jest.mock('@/features/common/hooks', () => ({ useCompany: () => ({ name: 'Fake Shop' }) }));
jest.mock('@/features/agent/hooks', () => ({
  useAddMember: () => ({ mutateAsync: (b: unknown) => mockAdd(b), isPending: false }),
  useAgentSchemes: () => ({ data: { items: [{ id: 'sch-1', name: 'Gold Saver', can_add: true, slots_remaining: 5, capacity: 10 }, { id: 'sch-full', name: 'Full One', can_add: false, slots_remaining: 0, capacity: 10 }] }, isLoading: false, isRefetching: false, refetch: jest.fn() }),
}));
jest.mock('@/lib/pickImage', () => ({ pickImage: jest.fn(), filePart: (i: unknown) => i }));
jest.mock('@/store/uiStore', () => ({ useUiStore: (sel: (s: any) => unknown) => sel({ showToast: mockToast }) }));
jest.mock('@/store/outboxStore', () => ({ uuid: () => 'event-1' }));

const ok = { id: 'r1', created: true, member_id: 'm1', customer_id: 'c1', member_no: 'NP-9', login_created: true, invite_sms: 'queued', receipt_sms: 'not_collected', payment_collected: false,
  receipt: { receipt_number: 'MF-1', issued_at: '2026-12-31T10:00:00Z', company_name: 'Fake Shop', branch_name: null, customer_name: 'Fake Customer', member_no: 'NP-9', scheme_name: 'Gold Saver', fee_amount: 2000, cycle_no: 1, frequency: 'monthly', agent_name: 'A', agent_code: 'AG1', collected_by: 'A' } };
beforeEach(() => { mockAdd.mockReset(); mockToast.mockReset(); mockAdd.mockResolvedValue(ok); });
const type = async (label: string, v: string) => { await fireEvent.changeText(screen.getByLabelText(label), v); };

const pickScheme = async () => { await fireEvent.press(screen.getByLabelText('scheme-sch-1')); };

describe('Add member', () => {
  it('asks for the scheme first: no form and no pre-selected scheme until one is chosen; a full scheme cannot be chosen', async () => {
    await render(<AddMemberScreen />);
    expect(screen.getByText('schemeCard.pickFirst')).toBeTruthy();
    expect(screen.queryByLabelText('joinReq.name')).toBeNull();
    expect(screen.queryByLabelText('joinReq.add')).toBeNull();
    await fireEvent.press(screen.getByLabelText('scheme-sch-full'));
    expect(screen.queryByLabelText('joinReq.name')).toBeNull();
    await pickScheme();
    expect(screen.getByLabelText('joinReq.name')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('schemeCard.change'));
    expect(screen.queryByLabelText('joinReq.name')).toBeNull();
  });
  it('has a single Add member button and nothing about collecting payment', async () => {
    await render(<AddMemberScreen />);
    await pickScheme();
    expect(screen.getByLabelText('joinReq.add')).toBeTruthy();
    expect(screen.queryByLabelText('reg.add')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
  it('refuses to send without an address and says so; nothing is created', async () => {
    await render(<AddMemberScreen />);
    await pickScheme();
    await type('joinReq.name', 'Fake Customer'); await type('joinReq.phone', '0771234567');
    await fireEvent.press(screen.getByLabelText('joinReq.add'));
    expect(mockAdd).not.toHaveBeenCalled();
    expect(screen.getByText('addMember.needAddress')).toBeTruthy();
  });
  it('sends the member WITHOUT photos or NIC, with the chosen scheme, then shows the done page that says no money was taken and the commission added', async () => {
    mockAdd.mockResolvedValue({ ...ok, commission_added: 1200 });
    await render(<AddMemberScreen />);
    await pickScheme();
    await type('joinReq.name', 'Fake Customer'); await type('joinReq.phone', '0771234567'); await type('addMember.address *', '12 Test Road, Colombo');
    await fireEvent.press(screen.getByLabelText('joinReq.add'));
    await waitFor(() => expect(screen.getByText('addMember.doneTitle')).toBeTruthy());
    const form = mockAdd.mock.calls[0][0] as FormData;
    expect(form.get('address')).toBe('12 Test Road, Colombo');
    expect(form.get('scheme_id')).toBe('sch-1');
    expect(screen.getByText('schemeCard.commissionAdded')).toBeTruthy();
    expect(form.get('nic_front')).toBeNull(); expect(form.get('nic_number')).toBeNull();
    expect(form.get('payment_collected')).toBeNull();
    expect(screen.getByText('addMember.firstPaymentLater')).toBeTruthy();
    expect(screen.queryByText('fallback')).toBeNull(); // the SMS was queued: no WhatsApp fallback
  });
  it('shows the WhatsApp fallback only when the server returned credentials', async () => {
    mockAdd.mockResolvedValue({ ...ok, invite_sms: 'gateway_off', login_fallback: { user_id: 'NP-9', temp_password: 'Zq7Xp2Lm' } });
    await render(<AddMemberScreen />);
    await pickScheme();
    await type('joinReq.name', 'Fake Customer'); await type('joinReq.phone', '0771234567'); await type('addMember.address *', '12 Test Road, Colombo');
    await fireEvent.press(screen.getByLabelText('joinReq.add'));
    await waitFor(() => expect(screen.getByText('fallback')).toBeTruthy());
  });
});

describe('unpaid member card', () => {
  it('renders the blinking overlay only when active', async () => {
    const { rerender } = await render(<BlinkRed active testID="c"><MockText>x</MockText></BlinkRed>);
    expect(screen.getByTestId('c').props.style).toBeTruthy();
    await rerender(<BlinkRed active={false} testID="c"><MockText>x</MockText></BlinkRed>);
    expect(screen.getByText('x')).toBeTruthy();
  });
  it('the members list marks unpaid members and offers the separate first-payment bill', () => {
    const src = readFileSync(join(__dirname, '..', 'app/(agent)/members/index.tsx'), 'utf8');
    expect(src).toContain('active={!!m.unpaid_due}');
    expect(src).toContain('m.first_payment_pending');
    expect(src).not.toContain('/register-customer');
  });
});
