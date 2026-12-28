import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { WalletOtpResponse } from '@contracts/smartbuy';
import { Button } from '@/components/Button';
import { Text } from '@/components/Text';
import { Card, Field } from '@/components/ui';
import { useTheme } from '@/theme';
import { errorMessage } from '@/lib/errors';
import { useUiStore } from '@/store/uiStore';

/**
 * v1.1 B: spending the wallet needs a 6-digit code texted to the customer's own mobile. This box asks the server to send it (`request`), then takes
 * the code. The server checks it when the order is placed; nothing about the code is kept on the phone beyond what the person types.
 * `forMember`: an agent is buying for a verified member, so the code goes to the MEMBER's phone and they read it out.
 */
export function WalletOtpBox({ request, code, onCode, forMember = false, invalid = false }: {
  request: () => Promise<WalletOtpResponse>;
  code: string;
  onCode: (v: string) => void;
  forMember?: boolean;
  /** The customer tried to place the order without a valid code: outline the box and say what is missing. */
  invalid?: boolean;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const showToast = useUiStore((s) => s.showToast);
  const [sent, setSent] = useState<WalletOtpResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const id = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);

  const send = async () => {
    if (busy || wait > 0) return;
    setBusy(true);
    try {
      const r = await request();
      setSent(r);
      onCode('');
      setWait(r.resend_in_seconds);
    } catch (e) {
      showToast(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card style={[{ marginBottom: 14 }, invalid ? { borderWidth: 2, borderColor: theme.colors.error } : null]}>
      <Text size={13} weight={800} style={{ marginBottom: 6 }}>{t('walletOtp.title')}</Text>
      {invalid ? <Text size={12} weight={700} color="error" style={{ marginBottom: 8 }}>⚠ {t('checkout.walletCodeMissing')}</Text> : null}
      {!sent ? (
        <>
          <Text size={12} color="textMuted" style={{ marginBottom: 10 }}>{t('walletOtp.needed')}</Text>
          <Button label={forMember ? t('walletOtp.sendMember') : t('walletOtp.send')} variant="secondaryBlock" loading={busy} onPress={send} fullWidth />
        </>
      ) : (
        <View style={{ gap: 8 }}>
          <Text size={12} color="textMuted">
            {t(forMember ? 'walletOtp.sentMember' : 'walletOtp.sent', { phone: sent.phone_masked ?? '', minutes: Math.round(sent.expires_in_seconds / 60) })}
          </Text>
          <Field
            label={t('walletOtp.label')}
            value={code}
            keyboardType="number-pad"
            maxLength={6}
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            onChangeText={(v) => onCode(v.replace(/\D/g, '').slice(0, 6))}
          />
          <Button
            label={wait > 0 ? t('walletOtp.resendIn', { s: wait }) : t('walletOtp.resend')}
            variant="link"
            disabled={wait > 0 || busy}
            onPress={send}
          />
        </View>
      )}
    </Card>
  );
}

/** The code is ready to send with the order once it is six digits. */
export const walletCodeReady = (code: string): boolean => /^\d{6}$/.test(code);

/** The sentence under the total when the wallet pays part of the order: wallet pays products, the rest (incl. delivery) is cash on delivery. */
export function splitKey(rest: number): 'walletOtp.split' | 'walletOtp.splitNone' {
  return rest > 0.004 ? 'walletOtp.split' : 'walletOtp.splitNone';
}
