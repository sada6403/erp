// M7 flow helpers (pure, tested): the form -> check body, the bill lines, and the complete body. Nothing is created until the bill is completed.
import type { RegisterMemberRequest, RegistrationBillPreview } from '@contracts/memberRegistration';

export interface RegistrationForm {
  schemeId: string; name: string; phone: string; nic: string; address: string; notes: string; fee: number;
}

/** The body of the check step (the form as the server validates it). No payment flag: nothing is collected yet. */
export function buildCheckBody(f: RegistrationForm, eventId: string, confirmedExisting: boolean): Omit<RegisterMemberRequest, 'payment_collected'> {
  return {
    client_event_id: eventId, scheme_id: f.schemeId, full_name: f.name.trim(), phone: f.phone.trim(),
    nic_number: f.nic.trim() ? f.nic.trim().toUpperCase() : null, address: f.address.trim() || null, notes: f.notes.trim() || null,
    fee_amount: f.fee, ...(confirmedExisting ? { confirm_existing_account: true } : {}),
  };
}

/** The body of the real registration: the same attempt id (a retry never registers twice) plus the payment confirmation made by completing the bill. */
export function buildCompleteBody(f: RegistrationForm, eventId: string, confirmedExisting: boolean): RegisterMemberRequest {
  return { ...buildCheckBody(f, eventId, confirmedExisting), payment_collected: true };
}

/** The single bill line of the First payment page: scheme, cycle 1 and the scheme's first-period contribution. */
export function billLine(b: Pick<RegistrationBillPreview, 'scheme_name' | 'cycle_no' | 'frequency' | 'amount'>): { label: string; period: 'week' | 'month'; amount: number } {
  return { label: `${b.scheme_name} - cycle ${b.cycle_no || 1}`, period: b.frequency === 'weekly' ? 'week' : 'month', amount: b.amount };
}
