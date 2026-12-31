import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { Image } from 'expo-image';
import { usePreventScreenCapture } from 'expo-screen-capture';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { RegisterMemberResponse } from '@contracts/memberRegistration';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Shell';
import { Text } from '@/components/Text';
import { Card, Field, SkeletonList } from '@/components/ui';
import { Heading, SectionLabel } from '@/components/launch';
import { CredentialsFallback } from '@/features/agent/CredentialsFallback';
import { useAddMember, useAgentSchemes } from '@/features/agent/hooks';
import { SchemeCard } from '@/features/agent/SchemeCard';
import { canPick } from '@/features/agent/schemeText';
import { isValidMobile, isValidNic } from '@/features/agent/joinValidation';
import { useCompany } from '@/features/common/hooks';
import { toAppError } from '@/api/client';
import { errorMessage } from '@/lib/errors';
import { formatRs } from '@/lib/money';
import { filePart, pickImage, type PickedImage } from '@/lib/pickImage';
import { uuid } from '@/store/outboxStore';
import { useUiStore } from '@/store/uiStore';
import { radii, useTheme } from '@/theme';

/**
 * v1.2 "Add member": the agent adds a Smart Buy customer directly. No admin or branch approval and no money is taken here: the customer, the member
 * and the app login are created at once and the login (user id + temporary password) is texted to the number entered. When the text cannot be sent
 * the agent gets the one-time login for WhatsApp. v1.5: the agent first SELECTS the scheme (an open scheme or one assigned to them; no more scheme-less add), then registers
 * the customer, and the scheme's commission is added to their commission. ADDRESS is mandatory; the two NIC photos are optional. The first payment is a separate, later
 * action on the member's card in the members list (it texts the customer the receipt and prints the bill).
 */
export default function AddMemberScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const showToast = useUiStore((s) => s.showToast);
  const company = useCompany();
  usePreventScreenCapture(); // the form can show NIC photos
  const schemes = useAgentSchemes();
  const params = useLocalSearchParams<{ scheme?: string }>();
  const add = useAddMember();
  const [schemeId, setSchemeId] = useState<string | null>(typeof params?.scheme === 'string' ? params.scheme : null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [nic, setNic] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [front, setFront] = useState<PickedImage | null>(null);
  const [back, setBack] = useState<PickedImage | null>(null);
  const [eventId, setEventId] = useState(() => uuid());
  const [confirmExisting, setConfirmExisting] = useState<'ask' | 'yes' | null>(null);
  const [done, setDone] = useState<RegisterMemberResponse | null>(null);
  const [donePhone, setDonePhone] = useState('');
  const items = schemes.data?.items ?? [];
  const chosenScheme = items.find((s) => s.id === schemeId && canPick(s)) ?? null; // nothing is pre-selected: the agent must choose
  const [formError, setFormError] = useState('');
  const [errors, setErrors] = useState<{ name?: string; phone?: string; nic?: string; address?: string }>({});

  const pick = async (side: 'front' | 'back') => {
    const img = await pickImage(t, `nic-${side}`, () => showToast(t('joinReq.permission')));
    if (img) (side === 'front' ? setFront : setBack)(img);
  };

  const validate = () => {
    const e: typeof errors = {};
    if (name.trim().length < 2) e.name = t('addMember.needName');
    if (!phone.trim() || !isValidMobile(phone)) e.phone = t('joinReq.badPhone');
    if (nic.trim() && !isValidNic(nic)) e.nic = t('joinReq.badNic');
    if (address.trim().length < 5) e.address = t('addMember.needAddress');
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const send = async (confirmed = confirmExisting === 'yes') => {
    setFormError('');
    if (!validate()) { setFormError(t('addMember.fixFields')); return; } // shown under the button and on each field, not only as a short toast
    if (schemes.isLoading) { setFormError(t('addMember.loadingSchemes')); return; }
    if (!chosenScheme) { setFormError(t('schemeCard.needScheme')); return; }
    const form = new FormData();
    form.append('client_event_id', eventId); // a retry after a dropped connection never adds the member twice
    form.append('scheme_id', chosenScheme.id); // every added customer belongs to the scheme the agent selected
    form.append('full_name', name.trim());
    form.append('phone', phone.trim());
    if (nic.trim()) form.append('nic_number', nic.trim().toUpperCase());
    form.append('address', address.trim());
    if (notes.trim()) form.append('notes', notes.trim());
    if (confirmed) form.append('confirm_existing_account', 'true');
    if (front) form.append('nic_front', filePart(front));
    if (back) form.append('nic_back', filePart(back));
    try {
      const res = await add.mutateAsync(form);
      setDonePhone(phone.trim());
      setDone(res);
      setSchemeId(null); setName(''); setPhone(''); setNic(''); setAddress(''); setNotes(''); setFront(null); setBack(null); setConfirmExisting(null); setErrors({}); setFormError(''); setEventId(uuid());
    } catch (e) {
      if (toAppError(e).code === 'ACCOUNT_EXISTS') { setConfirmExisting('ask'); return; }
      const msg = errorMessage(e, t);
      setFormError(msg); showToast(msg);
    }
  };

  const photo = (side: 'front' | 'back', img: PickedImage | null) => (
    <Pressable key={side} accessibilityRole="button" accessibilityLabel={t(side === 'front' ? 'joinReq.front' : 'joinReq.back')} onPress={() => pick(side)}
      style={{ flex: 1, minHeight: 110, borderRadius: radii.chip, borderWidth: 1, borderStyle: 'dashed', borderColor: theme.colors.surfaceBorder, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', padding: 6 }}>
      {img ? <Image source={{ uri: img.uri }} style={{ width: '100%', height: 90, borderRadius: 8 }} contentFit="cover" /> : <Text size={22}>{'📷'}</Text>}
      <Text size={12} weight={700} color="textMuted" style={{ marginTop: 4 }}>{t(side === 'front' ? 'joinReq.front' : 'joinReq.back')}</Text>
      <Text size={12} color="primary">{t(img ? 'joinReq.changePhoto' : 'joinReq.addPhoto')}</Text>
    </Pressable>
  );

  if (done) {
    const smsOk = done.invite_sms === 'queued' || done.invite_sms === 'replay';
    return (
      <Screen>
        <SectionLabel>{t('nav.members')}</SectionLabel>
        <Heading title={t('addMember.doneTitle')} sub={t('addMember.doneSub')} />
        <Card radius={16} padding={16}>
          <Text size={15} weight={800}>{done.customer_name ?? done.receipt?.customer_name ?? ''}</Text>
          {done.receipt ? <Text size={13} color="textMuted">{done.receipt.scheme_name}</Text> : null}
          {done.member_no ? <Text size={13} style={{ marginTop: 6 }}>{`${t('reg.userId')}: ${done.member_no}`}</Text> : null}
          <Text size={13} color={smsOk || !done.login_created ? 'success' : 'warning'} style={{ marginTop: 6 }}>
            {done.login_created ? (smsOk ? t('reg.smsSent') : t('reg.smsNotSent')) : t('reg.hadAccount')}
          </Text>
          {done.commission_added ? <Text size={13} weight={700} color="success" style={{ marginTop: 6 }}>{t('schemeCard.commissionAdded', { amount: formatRs(done.commission_added, { decimals: 0 }) })}</Text> : null}
          {done.member_id ? <Text size={12} color="textMuted" style={{ marginTop: 8 }}>{t('addMember.firstPaymentLater')}</Text> : null}
        </Card>
        {done.login_fallback ? (
          <CredentialsFallback userId={done.login_fallback.user_id} password={done.login_fallback.temp_password} phone={donePhone} appName={company?.name || t('app.name')} />
        ) : null}
        <Button label={t('addMember.another')} variant="secondaryBlock" fullWidth onPress={() => setDone(null)} />
        <Button label={t('addMember.toMembers')} variant="primaryBlock" fullWidth onPress={() => router.replace('/members')} />
      </Screen>
    );
  }

  return (
    <Screen onRefresh={() => { void schemes.refetch(); }} refreshing={schemes.isRefetching}>
      <View style={{ gap: 6 }}>
        <SectionLabel>{t('nav.members')}</SectionLabel>
        <Heading title={t('addMember.title')} sub={t('addMember.sub')} />
      </View>
      {!chosenScheme ? (
        <View style={{ gap: 10 }}>
          <Text size={14} weight={700}>{t('schemeCard.pickTitle')}</Text>
          <Text size={13} color="textMuted">{t('schemeCard.pickFirst')}</Text>
          {schemes.isLoading ? <SkeletonList rows={2} height={120} /> : items.length === 0 ? (
            <Text size={13} color="textMuted">{t('schemeCard.noneForAdd')}</Text>
          ) : items.map((s) => (
            <SchemeCard key={s.id} scheme={s} mode="agent" selected={s.id === schemeId} onPress={canPick(s) ? () => setSchemeId(s.id) : undefined} />
          ))}
        </View>
      ) : (
      <Card radius={16} padding={16}>
        <Text size={12} weight={700} color="textMuted" style={{ marginBottom: 6 }}>{t('joinReq.scheme')}</Text>
        <View style={{ marginBottom: 12, gap: 8 }}>
          <SchemeCard scheme={chosenScheme} mode="agent" selected />
          <Button label={t('schemeCard.change')} variant="secondaryBlock" fullWidth onPress={() => { setSchemeId(null); setFormError(''); }} />
        </View>
        <Field label={t('joinReq.name')} value={name} onChangeText={setName} maxLength={255} error={errors.name} />
        <Field label={t('joinReq.phone')} value={phone} onChangeText={(v) => { setPhone(v); setConfirmExisting(null); }} keyboardType="phone-pad" maxLength={16} error={errors.phone} />
        <Field label={`${t('addMember.address')} *`} value={address} onChangeText={setAddress} maxLength={512} multiline numberOfLines={3} error={errors.address} />
        <Field label={t('reg.nicOptional')} value={nic} onChangeText={setNic} autoCapitalize="characters" autoCorrect={false} maxLength={12} error={errors.nic} />
        <Text size={12} weight={700} color="textMuted" style={{ marginBottom: 6 }}>{t('addMember.photosOptional')}</Text>
        <View style={{ flexDirection: 'row', gap: 10, marginBottom: 12 }}>{photo('front', front)}{photo('back', back)}</View>
        <Field label={t('reg.notes')} value={notes} onChangeText={setNotes} maxLength={2000} multiline numberOfLines={3} hint={t('reg.notesHint')} />
        {confirmExisting === 'ask' ? (
          <View accessibilityRole="alert" style={{ borderWidth: 1, borderColor: theme.colors.warning, borderRadius: radii.chip, padding: 12, marginTop: 8, gap: 8 }}>
            <Text size={14} weight={800}>{t('reg.existsTitle')}</Text>
            <Text size={13} color="textMuted">{t('reg.existsBody')}</Text>
            <Button label={t('reg.existsConfirm')} variant="primaryBlock" fullWidth loading={add.isPending} onPress={() => { setConfirmExisting('yes'); void send(true); }} />
            <Button label={t('reg.existsCancel')} variant="secondaryBlock" fullWidth onPress={() => setConfirmExisting(null)} />
          </View>
        ) : (
          <>
          {formError ? <Text size={13} weight={700} color="error" accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ marginTop: 8 }}>{formError}</Text> : null}
          <Button label={t('joinReq.add')} variant="primaryBlock" fullWidth loading={add.isPending} onPress={() => void send(false)} style={{ marginTop: 8 }} />
          </>
        )}
      </Card>
      )}
      <Button label={t('common.back')} variant="secondaryBlock" fullWidth onPress={() => (router.canGoBack() ? router.back() : router.replace('/members'))} />
    </Screen>
  );
}
