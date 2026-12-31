import React, { useMemo, useState } from 'react';
import { Linking, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { VisitDto, VisitOutcome } from '@contracts/staff';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Shell';
import { Text } from '@/components/Text';
import { Badge, Card, EmptyState, ErrorState, Field, Pill, SectionHeader, SkeletonList } from '@/components/ui';
import { useIsStaff, useLogVisit, useVisitReport, useVisitsToday } from '@/features/staff/hooks';
import { useLiveLocation } from '@/features/staff/location';
import { thisMonth } from '@/features/agent/month';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatTime } from '@/lib/format';
import { useUiStore } from '@/store/uiStore';

const OUTCOMES: VisitOutcome[] = ['purchased', 'not_interested', 'come_back', 'not_at_home', 'already_member'];
const FOLLOW: { days: number; key: string }[] = [{ days: 1, key: 'tomorrow' }, { days: 3, key: 'in3' }, { days: 7, key: 'week' }];
const DAY = 24 * 3600 * 1000;

/** Field visits: log a visit (GPS + outcome, works offline), today's visits and follow-ups due; managers also see their team's visit report. */
export default function VisitsScreen() {
  const { t } = useTranslation();
  const showToast = useUiStore((s) => s.showToast);
  const today = useVisitsToday();
  const isStaff = useIsStaff();
  const report = useVisitReport(thisMonth(), isStaff);
  const log = useLogVisit();
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState('');
  const [phone, setPhone] = useState('');
  const [outcome, setOutcome] = useState<VisitOutcome>('purchased');
  const [reason, setReason] = useState('');
  const [days, setDays] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [address, setAddress] = useState('');
  const loc = useLiveLocation();
  const [busy, setBusy] = useState(false);
  /** Visits saved offline that the server list does not show yet (cleared once the same name appears in today's list). */
  const [queued, setQueued] = useState<{ name: string; outcome: VisitOutcome; at: string }[]>([]);
  const waiting = useMemo(() => {
    const seen = new Set((today.data?.visits ?? []).map((v) => (v.prospect_name ?? '').trim().toLowerCase()));
    return queued.filter((q) => !seen.has(q.name.trim().toLowerCase()));
  }, [queued, today.data]);

  const reset = () => { setWho(''); setPhone(''); setOutcome('purchased'); setReason(''); setDays(null); setNotes(''); setAddress(''); loc.clear(); };

  const locate = async () => {
    const r = await loc.capture();
    if (r?.address && address.trim().length === 0) setAddress(r.address); // only fills an empty box: never overwrites what the officer typed
  };

  const save = async () => {
    if (who.trim().length < 2) return showToast(t('sf.visits.needWho'));
    if (outcome === 'not_interested' && reason.trim().length < 2) return showToast(t('sf.visits.needReason'));
    if (outcome === 'come_back' && days == null) return showToast(t('sf.visits.needFollow'));
    setBusy(true);
    try {
      const out = await log({
        prospect_name: who.trim(), ...(phone.trim() ? { prospect_phone: phone.trim() } : {}), outcome,
        ...(outcome === 'not_interested' ? { reason: reason.trim() } : {}),
        ...(outcome === 'come_back' && days != null ? { follow_up_at: new Date(Date.now() + days * DAY).toISOString() } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(address.trim() ? { address: address.trim() } : {}),
      }, loc.fix);
      if (out.result === 'queued') setQueued((q) => [...q, { name: who.trim(), outcome, at: new Date().toISOString() }]);
      showToast(out.result === 'queued' ? t('sf.visits.queued') : out.gps ? t('sf.visits.saved') : t('sf.visits.savedNoGps'));
      reset();
      setOpen(false);
    } catch (e) {
      showToast(errorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };

  const row = (v: VisitDto, showFollow = false) => (
    <Card key={v.id} radius={14} padding={12}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
        <Text size={13} weight={700} style={{ flex: 1 }}>{v.prospect_name ?? '—'}</Text>
        {v.gps_missing ? <Badge label={t('sf.visits.gpsMissing')} bg="warningBg" fg="warning" /> : null}
      </View>
      <Text size={11} color="textMuted">
        {`${t(`sf.outcome.${v.outcome}`)} • ${showFollow && v.follow_up_at ? `${t('sf.visits.followOn')} ${formatDate(v.follow_up_at)}` : formatTime(v.visited_at)}`}
      </Text>
      {v.address ? <Text size={11} color="textMuted" style={{ marginTop: 2 }}>{`📍 ${v.address}`}</Text> : null}
      {v.notes ? <Text size={11} color="textMuted" style={{ marginTop: 2 }}>{v.notes}</Text> : null}
    </Card>
  );

  return (
    <Screen onRefresh={() => { void today.refetch(); if (isStaff) void report.refetch(); }} refreshing={today.isRefetching}>
      <View>
        <Text size={18} weight={800}>{t('sf.visits.title')}</Text>
        <Text size={12} color="textMuted" style={{ marginTop: 3 }}>{t('sf.visits.gpsNote')}</Text>
      </View>

      {!open ? (
        <Button label={t('sf.visits.log')} variant="primaryBlock" fullWidth onPress={() => setOpen(true)} />
      ) : (
        <Card radius={16} padding={16}>
          <Field label={t('sf.visits.who')} value={who} onChangeText={setWho} maxLength={255} />
          <Field label={t('sf.visits.phone')} value={phone} onChangeText={setPhone} keyboardType="phone-pad" maxLength={20} />
          <Text size={11} weight={700} color="textMuted" style={{ marginBottom: 6 }}>{t('sf.visits.outcome')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
            {OUTCOMES.map((o) => <Pill key={o} label={t(`sf.outcome.${o}`)} active={outcome === o} onPress={() => setOutcome(o)} />)}
          </View>
          {outcome === 'not_interested' ? <Field label={t('sf.visits.reason')} value={reason} onChangeText={setReason} maxLength={300} /> : null}
          {outcome === 'come_back' ? (
            <View style={{ marginBottom: 12 }}>
              <Text size={11} weight={700} color="textMuted" style={{ marginBottom: 6 }}>{t('sf.visits.followUp')}</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {FOLLOW.map((f) => <Pill key={f.days} label={t(`sf.visits.${f.key}`)} active={days === f.days} onPress={() => setDays(f.days)} />)}
              </View>
            </View>
          ) : null}
          <Field label={t('sf.visits.address')} hint={t('sf.visits.addressHint')} value={address} onChangeText={setAddress} maxLength={500} multiline />
          <View style={{ marginBottom: 12, gap: 8 }}>
            <Button label={loc.state === 'locating' ? t('sf.visits.locLocating') : `📍 ${t(loc.state === 'ready' ? 'sf.visits.locAgain' : 'sf.visits.locUse')}`} variant="secondaryBlock" fullWidth loading={loc.state === 'locating'} onPress={() => void locate()} />
            <Text size={12} color={loc.state === 'ready' ? (loc.fresh ? 'primary' : 'warning') : loc.state === 'idle' || loc.state === 'locating' ? 'textMuted' : 'error'} lineHeightRatio={1.4} accessibilityLiveRegion="polite">
              {loc.state === 'ready' && loc.fix
                ? t(loc.fresh ? 'sf.visits.locReady' : 'sf.visits.locReadyOld', { m: Math.round(loc.fix.accuracy ?? 0) })
                : loc.state === 'idle' ? t('sf.visits.locNone')
                : loc.state === 'locating' ? t('sf.visits.locLocating')
                : t(`sf.visits.${({ denied: 'locDenied', blocked: 'locBlocked', off: 'locOff', timeout: 'locTimeout', error: 'locError', ready: 'locReady' } as const)[loc.state]}`)}
            </Text>
            {loc.state === 'blocked' || loc.state === 'off' ? <Button label={t('sf.visits.openSettings')} variant="link" onPress={() => void Linking.openSettings()} /> : null}
          </View>
          <Field label={t('sf.visits.notes')} value={notes} onChangeText={setNotes} maxLength={1000} />
          <View style={{ gap: 8 }}>
            <Button label={t('sf.visits.save')} variant="primaryBlock" fullWidth loading={busy} onPress={save} />
            <Button label={t('common.cancel')} variant="secondaryBlock" fullWidth onPress={() => { reset(); setOpen(false); }} />
          </View>
        </Card>
      )}

      {today.isLoading ? <SkeletonList rows={2} height={64} /> : today.isError ? <ErrorState onRetry={() => today.refetch()} /> : (
        <>
          {(today.data?.follow_ups.length ?? 0) > 0 ? (
            <View style={{ gap: 8 }}>
              <SectionHeader icon={'⏰'} title={t('sf.visits.followUps')} />
              {today.data?.follow_ups.map((v) => row(v, true))}
            </View>
          ) : null}
          <SectionHeader icon={'📍'} title={t('sf.visits.today')} />
          {waiting.length > 0 ? (
            <View style={{ gap: 8 }}>
              {waiting.map((q) => (
                <Card key={`${q.name}-${q.at}`} radius={14} padding={12}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                    <Text size={13} weight={700} style={{ flex: 1 }}>{q.name}</Text>
                    <Badge label={t('sf.visits.pending')} bg="warningBg" fg="warning" />
                  </View>
                  <Text size={11} color="textMuted">{`${t(`sf.outcome.${q.outcome}`)} • ${formatTime(q.at)}`}</Text>
                </Card>
              ))}
            </View>
          ) : null}
          {(today.data?.visits.length ?? 0) === 0 && waiting.length === 0 ? <EmptyState icon={'📍'} title={t('sf.visits.none')} /> : (
            <View style={{ gap: 8 }}>{today.data?.visits.map((v) => row(v))}</View>
          )}
        </>
      )}

      {isStaff && (report.data?.items.length ?? 0) > 1 ? (
        <View style={{ gap: 8 }}>
          <SectionHeader icon={'👥'} title={t('sf.visits.report')} />
          {report.data?.items.map((r) => (
            <Card key={r.staff_id} radius={14} padding={12}>
              <Text size={13} weight={700}>{r.name}</Text>
              <Text size={11} color="textMuted">{t('sf.visits.reportRow', { total: r.total, bought: r.purchased, gps: r.gps_missing, done: r.follow_ups_done, due: r.follow_ups_due })}</Text>
            </Card>
          ))}
        </View>
      ) : null}
    </Screen>
  );
}
