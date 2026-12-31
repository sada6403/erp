import en from '@/i18n/en.json';
import si from '@/i18n/si.json';
import ta from '@/i18n/ta.json';

// The reset-code header follows the channel: SMS says texted to the mobile number, the email fallback says emailed.
type D = { auth: Record<string, string> };
describe('forgot password reset header', () => {
  it.each([['en', en], ['ta', ta], ['si', si]])('%s has an SMS header that does not mention email', (_l, d) => {
    const s = (d as D).auth.subtitleResetSms;
    expect(s.length).toBeGreaterThan(10);
    expect(s.toLowerCase()).not.toContain('email');
    expect(s).not.toContain('மின்னஞ்சல்');
    expect(s).not.toContain('ඊමේල්');
  });
  it('english SMS header says texted to the mobile number', () => {
    expect((en as D).auth.subtitleResetSms).toMatch(/texted.*mobile number/);
  });
});
