import type { ForgotResponse } from '@contracts/auth';

/** What the Forgot-password screen shows after the server answers (server text is English only, so the screen uses i18n keys). */
export type ForgotOutcome = { kind: 'branch' } | { kind: 'email_code' } | { kind: 'sms_code' };

export function forgotOutcome(res: ForgotResponse): ForgotOutcome {
  if (res.method === 'sms_code') return { kind: 'sms_code' };
  return res.method === 'email_code' ? { kind: 'email_code' } : { kind: 'branch' };
}

/** Identifier typed on the Sign-in tab carries over; blank means the user must type one (an inline error, never a silent no-op). */
export function forgotIdentifierError(identifier: string): string | undefined {
  return identifier.trim() ? undefined : 'validation.identifierRequired';
}
