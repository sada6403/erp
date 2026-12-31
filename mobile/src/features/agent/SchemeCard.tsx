import React from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { AgentSchemeDto } from '@contracts/agent';
import type { StaffSchemeDto } from '@contracts/staffSchemes';
import { Text } from '@/components/Text';
import { Card } from '@/components/ui';
import { formatRs } from '@/lib/money';
import { formatDate } from '@/lib/format';
import { radii, useTheme } from '@/theme';
import { filledPct, slotsLeft } from './schemeText';

/**
 * One scheme with its details: what it costs, the product value, how many seats are still free (and the progress bar), who may add customers to it and
 * the commission per customer. `agent` (agent app: "You earn ...", my customer count) or `manager` (team view: who it is assigned to).
 */
export function SchemeCard({ scheme, mode, selected, onPress, footer }: {
  scheme: AgentSchemeDto | StaffSchemeDto; mode: 'agent' | 'manager'; selected?: boolean; onPress?: () => void; footer?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const full = scheme.slots_remaining <= 0;
  const agentScheme = mode === 'agent' ? (scheme as AgentSchemeDto) : null;
  const staffScheme = mode === 'manager' ? (scheme as StaffSchemeDto) : null;
  const blocked = agentScheme ? !agentScheme.can_add : full;
  const unit = t(scheme.frequency === 'weekly' ? 'schemeCard.week' : 'schemeCard.month');
  const assigned = scheme.assignment_type === 'assigned';
  const names = staffScheme?.assigned_agents.map((a) => a.name).join(', ') ?? '';
  const pct = filledPct(scheme);
  return (
    <Card radius={16} padding={14} onPress={onPress}
      style={{ borderWidth: selected ? 2 : 1, borderColor: selected ? theme.colors.primary : theme.colors.surfaceBorder, opacity: blocked ? 0.6 : 1 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Text size={15} weight={800} style={{ flex: 1 }}>{scheme.name}</Text>
        <View style={{ backgroundColor: assigned ? theme.colors.warningBg : theme.colors.successBg, paddingHorizontal: 8, paddingVertical: 2, borderRadius: radii.sm }}>
          <Text size={10} weight={800} color={assigned ? 'warning' : 'success'}>{assigned ? t(mode === 'agent' ? 'schemeCard.assignedYou' : 'schemeCard.assigned') : t('schemeCard.open')}</Text>
        </View>
      </View>
      <Text size={12} color="textMuted" style={{ marginTop: 3 }}>
        {`${t('schemeCard.each', { amount: formatRs(scheme.contribution_amount), unit })} • ${t('schemeCard.payments', { n: scheme.cycle_count })} • ${t('schemeCard.value')} ${formatRs(scheme.chit_value)}`}
      </Text>
      <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: pct }} style={{ height: 6, borderRadius: 3, backgroundColor: theme.colors.surfaceBorder, marginTop: 10, overflow: 'hidden' }}>
        <View style={{ width: `${pct}%`, height: 6, backgroundColor: full ? theme.colors.error : theme.colors.primary }} />
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}>
        <Text size={12} weight={700} color={full ? 'error' : 'primary'}>{full ? t('schemeCard.full') : t('schemeCard.needMore', { n: slotsLeft(scheme) })}</Text>
        <Text size={12} color="textMuted">{t('schemeCard.seatsLeft', { left: slotsLeft(scheme), cap: scheme.capacity })}</Text>
      </View>
      <Text size={12} color="textMuted">{t('schemeCard.joined', { n: scheme.joined })}</Text>
      {agentScheme ? (
        <Text size={12} weight={700} color={agentScheme.commission_per_member > 0 ? 'success' : 'textMuted'} style={{ marginTop: 6 }}>
          {agentScheme.commission_per_member > 0 ? t('schemeCard.commission', { amount: formatRs(agentScheme.commission_per_member, { decimals: 0 }) }) : t('schemeCard.commissionNone')}
        </Text>
      ) : (
        <Text size={12} color="textMuted" style={{ marginTop: 6 }}>
          {scheme.commission_per_member > 0 ? t('schemeCard.commissionMgr', { amount: formatRs(scheme.commission_per_member, { decimals: 0 }), pct: scheme.commission_pct }) : t('schemeCard.commissionNone')}
        </Text>
      )}
      {agentScheme && agentScheme.member_count > 0 ? <Text size={12} color="textMuted">{t('schemeCard.mine', { n: agentScheme.member_count })}</Text> : null}
      {staffScheme && assigned ? <Text size={12} color="textMuted" style={{ marginTop: 2 }}>{names ? t('schemeCard.assignedTo', { names }) : t('schemeCard.assignedNone')}</Text> : null}
      {scheme.next_draw_date ? <Text size={12} color="textMuted">{t('schemeCard.nextDraw', { date: formatDate(scheme.next_draw_date) })}</Text> : null}
      {agentScheme && !agentScheme.can_add && agentScheme.closed_reason ? <Text size={12} weight={700} color="error" style={{ marginTop: 4 }}>{agentScheme.closed_reason}</Text> : null}
      {footer}
    </Card>
  );
}
