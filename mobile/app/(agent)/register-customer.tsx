import React, { useState } from 'react';
import { draftHasData, useRegistrationDraft } from '@/store/registrationDraftStore';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { RegisterMemberResponse, RegistrationBillPreview } from '@contracts/memberRegistration';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Shell';
import { Text } from '@/components/Text';
import { Card, ErrorState, Field, SkeletonList } from '@/components/ui';
import { Heading, SectionLabel } from '@/components/launch';
import { ReceiptModal } from '@/features/agent/components';
import { CredentialsFallback } from '@/features/agent/CredentialsFallback';
import { FirstPaymentBill } from '@/features/agent/FirstPaymentBill';
import { useRegisterCheck, useRegisterMember } from '@/features/agent/hooks';
import { isValidMobile, isValidNic } from '@/features/agent/joinValidation';
import { buildMembershipReceiptText } from '@/features/agent/receipt';
import { buildCheckBody, buildCompleteBody } from '@/features/agent/registrationFlow';
import { useCompany } from '@/features/common/hooks';
import { useOpenSchemes } from '@/features/smartbuy/hooks';
import { toAppError } from '@/api/client';
import { errorMessage } from '@/lib/errors';
import { formatRs } from '@/lib/money';
import { useUiStore } from '@/store/uiStore';
import { radii, useTheme } from '@/theme';

/**
 * M7: the agent adds a Smart Buy customer in the field. Step 1: details + meeting notes + the scheme, then Confirm (and, when the number already has an
 * app account, the "add Smart Buy to it" confirmation). Confirm only CHECKS; it creates nothing. Step 2: the "First payment" bill opens for that customer
 * (scheme, cycle 1, the scheme's first-period contribution). The agent receives the cash and completes the bill: that single call creates the customer,
 * the member and the login, posts cycle 1 as paid, and texts the login then the receipt. The agent prints the bill on a Bluetooth thermal printer or
 * shares it as a PDF. The server refuses the registration without the bill being completed (payment_collected), so an abandoned form leaves nothing behind.
 */
export default function RegisterCustomerScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const showToast = useUiStore((s) => s.showToast);
  const company = useCompany();
  const schemes = useOpenSchemes();
  const register = useRegisterMember();
  const check = useRegisterCheck();
  // The form is a saved draft (see registrationDraftStore): it survives leaving the screen, closing the app and a restart.
  const draft = useRegistrationDraft();
  const { schemeId, name, phone, nic, address, notes, bill, eventId, confirmExisting } = draft;
  const setSchemeId = (v: string | null) => draft.patch({ schemeId: v });
  const setName = (v: string) => draft.patch({ name: v });
  const setPhone = (v: string) => draft.patch({ phone: v });
  const setNic = (v: string) => draft.patch({ nic: v });
  const setAddress = (v: string) => draft.patch({ address: v });
  const setNotes = (v: string) => draft.patch({ notes: v });
  const setBill = (v: RegistrationBillPreview | null) => draft.patch({ bill: v }); // the First payment bill page (nothing is created until it is completed)
  const setConfirmExisting = (v: 'ask' | 'yes' | null) => draft.patch({ confirmExisting: v });
  const hasDraft = draftHasData(draft);
  const [done, setDone] = useState<RegisterMemberResponse | null>(null);
  const [donePhone, setDonePhone] = useState<string>(''); // kept for the WhatsApp fallback only (the draft is cleared on completion)
  const [showReceipt, setShowReceipt] = useState(false);
  const items = schemes.data?.items ?? [];
  const chosen = schemeId ?? items[0]?.id ?? null;
  const scheme = items.find((s) => s.id === chosen);
  const fee = scheme?.contribution_amount ?? 0; // the first-period contribution of the chosen scheme (the server re-checks it on submit)
  const period = t(scheme?.frequency === 'weekly' ? 'reg.periodWeek' : 'reg.periodMonth');

  const form = { schemeId: chosen ?? '', name, phone, nic, address, notes, fee };

  /** Step 2: completing the bill is the registration. The same attempt id makes a retry (dropped connection, double tap) safe. */
  const complete = async (confirmed = confirmExisting === 'yes') => {
    try {
      const res = await register.mutateAsync(buildCompleteBody(form, eventId, confirmed));
      setDonePhone(phone); setDone(res); draft.clear(); setShowReceipt(true); // the registration is done: drop the draft (customer details); the bill opens ready to print or share
    } catch (e) {
      if (toAppError(e).code === 'ACCOUNT_EXISTS') { setBill(null); setConfirmExisting('ask'); return; }
      showToast(errorMessage(e, t));
    }
  };

  /** Step 1: Confirm. Checks everything on the server and opens the bill; creates nothing. */
  const send = async (confirmed = false) => {
    if (name.trim().length < 2 || !phone.trim()) return showToast(t('reg.needFields'));
    if (!isValidMobile(phone)) return showToast(t('joinReq.badPhone'));
    if (nic.trim() && !isValidNic(nic)) return showToast(t('joinReq.badNic'));
    if (!chosen) return showToast(t('joinReq.noSchemes'));
    if (!scheme) return showToast(t('joinReq.noSchemes'));
    try {
      const res = await check.mutateAsync(buildCheckBody(form, eventId, confirmed));
      if (res.amount <= 0 && !res.already_completed) return void complete(confirmed); // nothing to collect: no bill to pay
      setBill(res);
    } catch (e) {
      if (toAppError(e).code === 'ACCOUNT_EXISTS') { setConfirmExisting('ask'); return; }
      showToast(errorMessage(e, t));
    }
  };
  const another = () => {
    setDone(null); setDonePhone(''); draft.clear();
  };

  if (done) {
    const smsOk = done.invite_sms === 'queued' || done.invite_sms === 'login_exists' || done.invite_sms === 'replay';
    return (
      <Screen>
        <SectionLabel>{t('nav.members')}</SectionLabel>
        <Heading title={t('reg.doneTitle')} />
        <Card radius={16} padding={16}>
          <Text size={14} weight={700}>{done.receipt.customer_name}</Text>
          <Text size={12} color="textMuted">{`${done.receipt.scheme_name} • ${formatRs(done.receipt.fee_amount, { decimals: 0 })} • ${done.receipt.receipt_number}`}</Text>
          {done.member_no ? <Text size={12} style={{ marginTop: 6 }}>{`${t('reg.userId')}: ${done.member_no}`}</Text> : null}
          <Text size={12} color={smsOk ? 'success' : 'warning'} style={{ marginTop: 6 }}>
            {done.login_created ? (smsOk ? t('reg.smsSent') : t('reg.smsNotSent')) : t('reg.hadAccount')}
          </Text>
        </Card>
        {done.login_fallback ? (
          <CredentialsFallback userId={done.login_fallback.user_id} password={done.login_fallback.temp_password} phone={donePhone} appName={company?.name || t('app.name')} />
        ) : null}
        <Button label={t('reg.receipt')} icon={'🧾'} variant="primaryBlock" fullWidth onPress={() => setShowReceipt(true)} />
        <Button label={t('reg.another')} variant="secondaryBlock" fullWidth onPress={another} />
        <Button label={t('common.back')} variant="secondaryBlock" fullWidth onPress={() => (router.canGoBack() ? router.back() : router.replace('/members'))} />
        <ReceiptModal visible={showReceipt} text={buildMembershipReceiptText(done.receipt, company)} onClose={() => setShowReceipt(false)} />
      </Screen>
    );
  }

  if (bill) {
    return (
      <Screen>
        <FirstPaymentBill bill={bill} busy={register.isPending} onComplete={() => void complete()} onBack={() => setBill(null)} />
      </Screen>
    );
  }

  return (
    <Screen onRefresh={() => { void schemes.refetch(); }} refreshing={schemes.isRefetching}>
      <View style={{ gap: 6 }}>
        <SectionLabel>{t('nav.members')}</SectionLabel>
        <Heading title={t('reg.title')} sub={t('reg.sub')} />
      </View>
      {hasDraft ? (
        <View accessibilityRole="summary" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <Text size={11.5} color="textMuted" style={{ flex: 1 }}>{t('reg.draftSaved')}</Text>
          <Pressable accessibilityRole="button" hitSlop={10} onPress={() => draft.clear()}><Text size={11.5} weight={700} color="primary">{t('reg.clearDraft')}</Text></Pressable>
        </View>
      ) : null}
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
            {fee > 0 ? <Text size={11} color="textMuted" style={{ marginTop: 6 }}>{t('reg.billAfter')}</Text> : <Text size={12} color="textMuted" style={{ marginTop: 6 }}>{t('reg.noFee')}</Text>}
          </View>
          {confirmExisting === 'ask' ? (
            <View accessibilityRole="alert" style={{ borderWidth: 1, borderColor: theme.colors.warning, borderRadius: radii.chip, padding: 12, marginTop: 14, gap: 8 }}>
              <Text size={13} weight={800}>{t('reg.existsTitle')}</Text>
              <Text size={12} color="textMuted">{t('reg.existsBody')}</Text>
              <Button label={t('reg.existsConfirm')} variant="primaryBlock" fullWidth loading={check.isPending} onPress={() => { setConfirmExisting('yes'); void send(true); }} />
              <Button label={t('reg.existsCancel')} variant="secondaryBlock" fullWidth onPress={() => setConfirmExisting(null)} />
            </View>
          ) : (
            <Button label={t('reg.submit')} variant="primaryBlock" fullWidth loading={check.isPending} disabled={items.length === 0} onPress={() => void send(false)} style={{ marginTop: 14 }} />
          )}
        </Card>
      )}
      <Button label={t('common.back')} variant="secondaryBlock" fullWidth onPress={() => (router.canGoBack() ? router.back() : router.replace('/members'))} />
    </Screen>
  );
}
