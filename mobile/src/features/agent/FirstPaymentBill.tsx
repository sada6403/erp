import React from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { RegistrationBillPreview } from '@contracts/memberRegistration';
import { Button } from '@/components/Button';
import { Text } from '@/components/Text';
import { Card } from '@/components/ui';
import { billLine } from '@/features/agent/registrationFlow';
import { formatRs } from '@/lib/money';
import { useTheme } from '@/theme';

/**
 * M7 "First payment" bill, opened right after the agent confirms the form. The agent receives the cash and completes the bill here: completing it
 * is what creates the customer, the Smart Buy member and the login, posts cycle 1 as paid and sends the two texts. Nothing exists before that.
 */
export function FirstPaymentBill({ bill, busy, onComplete, onBack }: { bill: RegistrationBillPreview; busy: boolean; onComplete: () => void; onBack: () => void }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const line = billLine(bill);
  const amount = formatRs(line.amount, { decimals: 0 });
  return (
    <>
      <View>
        <Text size={18} weight={800}>{t('reg.billTitle')}</Text>
        <Text size={12} color="textMuted" style={{ marginTop: 3 }}>{t('reg.billSub')}</Text>
      </View>
      <Card radius={16} padding={16}>
        <Text size={11} color="textMuted">{[bill.company_name, bill.branch_name].filter(Boolean).join(' • ')}</Text>
        <Text size={15} weight={800} style={{ marginTop: 6 }}>{bill.customer_name}</Text>
        <Text size={12} color="textMuted">{bill.phone}</Text>
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.surfaceBorder, marginTop: 12, paddingTop: 12, flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
          <View style={{ flex: 1 }}>
            <Text size={13} weight={700}>{bill.scheme_name}</Text>
            <Text size={12} color="textMuted">{t('reg.billCycle', { period: t(line.period === 'week' ? 'reg.periodWeek' : 'reg.periodMonth') })}</Text>
          </View>
          <Text size={14} weight={700}>{amount}</Text>
        </View>
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.surfaceBorder, marginTop: 12, paddingTop: 10, flexDirection: 'row', justifyContent: 'space-between' }}>
          <Text size={13} weight={800}>{t('reg.billTotal')}</Text>
          <Text size={20} weight={800}>{amount}</Text>
        </View>
        <Text size={11} color="textMuted" style={{ marginTop: 10 }}>{t('reg.billNote', { amount })}</Text>
      </Card>
      <Button label={t('reg.billComplete', { amount })} variant="primaryBlock" fullWidth loading={busy} onPress={onComplete} />
      <Button label={t('reg.billBack')} variant="secondaryBlock" fullWidth disabled={busy} onPress={onBack} />
    </>
  );
}
