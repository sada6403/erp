import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { RegisterMemberResponse } from '@contracts/memberRegistration';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Shell';
import { Text } from '@/components/Text';
import { Card, ErrorState, Field, SkeletonList } from '@/components/ui';
import { ReceiptModal } from '@/features/agent/components';
import { useRegisterMember } from '@/features/agent/hooks';
import { isValidMobile, isValidNic } from '@/features/agent/joinValidation';
import { buildMembershipReceiptText } from '@/features/agent/receipt';
import { useCompany } from '@/features/common/hooks';
import { useOpenSchemes } from '@/features/smartbuy/hooks';
import { toAppError } from '@/api/client';
import { errorMessage } from '@/lib/errors';
import { formatRs } from '@/lib/money';
import { uuid } from '@/store/outboxStore';
import { useUiStore } from '@/store/uiStore';
import { radii, useTheme } from '@/theme';

/**
 * M7: the agent adds a Smart Buy customer in the field. Details + meeting notes, then the agent confirms the membership fee was collected in
 * cash (the first contribution of the scheme the agent picks: one month of a monthly plan, one week of a weekly plan, taken from the POS scheme).
 * The registration completes ONLY with that tick (the server refuses without it): it creates the member and the app login, records the first
 * contribution and texts the customer the login and the payment receipt. The agent prints the receipt on a Bluetooth thermal printer or shares it as a PDF.
 */
export default function RegisterCustomerScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const showToast = useUiStore((s) => s.showToast);
  const company = useCompany();
  const schemes = useOpenSchemes();
  const register = useRegisterMember();
  const [schemeId, setSchemeId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [nic, setNic] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [collected, setCollected] = useState(false);
  const [eventId, setEventId] = useState(() => uuid()); // one id per attempt: a retry after a dropped connection never registers twice
  const [done, setDone] = useState<RegisterMemberResponse | null>(null);
  const [showReceipt, setShowReceipt] = useState(false);
  // the server found an app account on this number: the agent must confirm before Smart Buy is added to it (it never says whose account it is)
  const [confirmExisting, setConfirmExisting] = useState<'ask' | 'yes' | null>(null);
  const items = schemes.data?.items ?? [];
  const chosen = schemeId ?? items[0]?.id ?? null;
  const scheme = items.find((s) => s.id === chosen);
  const fee = scheme?.contribution_amount ?? 0; // the first-period contribution of the chosen scheme (the server re-checks it on submit)
  const period = t(scheme?.frequency === 'weekly' ? 'reg.periodWeek' : 'reg.periodMonth');

  const send = async (confirmed = false) => {
    if (name.trim().length < 2 || !phone.trim()) return showToast(t('reg.needFields'));
    if (!isValidMobile(phone)) return showToast(t('joinReq.badPhone'));
    if (nic.trim() && !isValidNic(nic)) return showToast(t('joinReq.badNic'));
    if (!chosen) return showToast(t('joinReq.noSchemes'));
    if (!scheme) return showToast(t('joinReq.noSchemes'));
    if (fee > 0 && !collected) return showToast(t('reg.tickFirst'));
    try {
      const res = await register.mutateAsync({
        client_event_id: eventId, scheme_id: chosen, full_name: name.trim(), phone: phone.trim(),
        nic_number: nic.trim() ? nic.trim().toUpperCase() : null, address: address.trim() || null, notes: notes.trim() || null,
        payment_collected: collected, fee_amount: fee,
        ...(confirmed ? { confirm_existing_account: true } : {}),
      });
      setDone(res);
      setShowReceipt(true);
    } catch (e) {
      if (toAppError(e).code === 'ACCOUNT_EXISTS') { setConfirmExisting('ask'); return; }
      showToast(errorMessage(e, t));
    }
  };
  const another = () => {
    setDone(null); setName(''); setPhone(''); setNic(''); setAddress(''); setNotes(''); setCollected(false); setEventId(uuid()); setConfirmExisting(null);
  };

  if (done) {
    const smsOk = done.invite_sms === 'queued' || done.invite_sms === 'login_exists' || done.invite_sms === 'replay';
    return (
      <Screen>
        <Text size={18} weight={800}>{t('reg.doneTitle')}</Text>
        <Card radius={16} padding={16}>
          <Text size={14} weight={700}>{done.receipt.customer_name}</Text>
          <Text size={12} color="textMuted">{`${done.receipt.scheme_name} • ${formatRs(done.receipt.fee_amount, { decimals: 0 })} • ${done.receipt.receipt_number}`}</Text>
          {done.member_no ? <Text size={12} style={{ marginTop: 6 }}>{`${t('reg.userId')}: ${done.member_no}`}</Text> : null}
          <Text size={12} color={smsOk ? 'success' : 'warning'} style={{ marginTop: 6 }}>
            {done.login_created ? (smsOk ? t('reg.smsSent') : t('reg.smsNotSent')) : t('reg.hadAccount')}
          </Text>
        </Card>
        <Button label={t('reg.receipt')} icon={'🧾'} variant="primaryBlock" fullWidth onPress={() => setShowReceipt(true)} />
        <Button label={t('reg.another')} variant="secondaryBlock" fullWidth onPress={another} />
        <Button label={t('common.back')} variant="secondaryBlock" fullWidth onPress={() => (router.canGoBack() ? router.back() : router.replace('/members'))} />
        <ReceiptModal visible={showReceipt} text={buildMembershipReceiptText(done.receipt, company)} onClose={() => setShowReceipt(false)} />
      </Screen>
    );
  }

  return (
    <Screen onRefresh={() => { void schemes.refetch(); }} refreshing={schemes.isRefetching}>
      <View>
        <Text size={18} weight={800}>{t('reg.title')}</Text>
        <Text size={12} color="textMuted" style={{ marginTop: 3 }}>{t('reg.sub')}</Text>
      </View>
      {schemes.isError ? <ErrorState onRetry={() => schemes.refetch()} /> : (
        <Card radius={16} padding={16}>
          <Text size={11} weight={700} color="textMuted" style={{ marginBottom: 6 }}>{t('joinReq.scheme')}</Text>
          {schemes.isLoading ? <SkeletonList rows={2} height={44} /> : items.length === 0 ? (
            <Text size={12} color="textMuted" style={{ marginBottom: 12 }}>{t('joinReq.noSchemes')}</Text>
          ) : (
            <View style={{ gap: 6, marginBottom: 12 }}>
              {items.map((s) => {
                const on = s.id === chosen;
                return (
                  <Pressable key={s.id} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => setSchemeId(s.id)}
                    style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: radii.chip, borderWidth: 1, borderColor: on ? theme.colors.primary : theme.colors.surfaceBorder }}>
                    <Text size={13} weight={on ? 700 : 400} color={on ? 'primary' : 'textMain'}>{`${s.name} (${formatRs(s.contribution_amount)})`}</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
          <Field label={t('joinReq.name')} value={name} onChangeText={setName} maxLength={255} />
          <Field label={t('joinReq.phone')} value={phone} onChangeText={(v) => { setPhone(v); setConfirmExisting(null); }} keyboardType="phone-pad" maxLength={16} />
          <Field label={t('reg.nicOptional')} value={nic} onChangeText={setNic} autoCapitalize="characters" autoCorrect={false} maxLength={12} />
          <Field label={t('joinReq.address')} value={address} onChangeText={setAddress} maxLength={512} />
          <Field label={t('reg.notes')} value={notes} onChangeText={setNotes} maxLength={2000} multiline numberOfLines={4} hint={t('reg.notesHint')} />

          <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.surfaceBorder, paddingTop: 12, marginTop: 4 }}>
            <Text size={12} color="textMuted">{t('reg.fee', { period })}</Text>
            <Text size={20} weight={800}>{schemes.isLoading ? '…' : formatRs(fee, { decimals: 0 })}</Text>
            {fee > 0 ? (
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: collected }} accessibilityLabel={t('reg.collected', { amount: formatRs(fee, { decimals: 0 }) })}
                onPress={() => setCollected((v) => !v)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, marginTop: 8 }}>
                <View style={{ width: 26, height: 26, borderRadius: 6, borderWidth: 2, borderColor: collected ? theme.colors.primary : theme.colors.surfaceBorder, alignItems: 'center', justifyContent: 'center', backgroundColor: collected ? theme.colors.primary : 'transparent' }}>
                  {collected ? <Text size={16} weight={800} style={{ color: theme.colors.white }}>{'✓'}</Text> : null}
                </View>
                <Text size={13} weight={700} style={{ flex: 1 }}>{t('reg.collected', { amount: formatRs(fee, { decimals: 0 }) })}</Text>
              </Pressable>
            ) : <Text size={12} color="textMuted" style={{ marginTop: 6 }}>{t('reg.noFee')}</Text>}
          </View>
          {confirmExisting === 'ask' ? (
            <View accessibilityRole="alert" style={{ borderWidth: 1, borderColor: theme.colors.warning, borderRadius: radii.chip, padding: 12, marginTop: 14, gap: 8 }}>
              <Text size={13} weight={800}>{t('reg.existsTitle')}</Text>
              <Text size={12} color="textMuted">{t('reg.existsBody')}</Text>
              <Button label={t('reg.existsConfirm')} variant="primaryBlock" fullWidth loading={register.isPending} onPress={() => { setConfirmExisting('yes'); void send(true); }} />
              <Button label={t('reg.existsCancel')} variant="secondaryBlock" fullWidth onPress={() => setConfirmExisting(null)} />
            </View>
          ) : (
            <Button label={t('reg.submit')} variant="primaryBlock" fullWidth loading={register.isPending} disabled={items.length === 0 || (fee > 0 && !collected)} onPress={() => void send(false)} style={{ marginTop: 14 }} />
          )}
          {fee > 0 && !collected ? <Text size={11} color="textMuted" style={{ marginTop: 6 }}>{t('reg.tickFirst')}</Text> : null}
        </Card>
      )}
      <Button label={t('common.back')} variant="secondaryBlock" fullWidth onPress={() => (router.canGoBack() ? router.back() : router.replace('/members'))} />
    </Screen>
  );
}
