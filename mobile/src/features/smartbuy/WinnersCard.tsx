import React from 'react';
import { Linking, Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { WinnerAnnouncementDto } from '@contracts/winners';
import { Text } from '@/components/Text';
import { formatDate } from '@/lib/format';
import { formatRs } from '@/lib/money';
import { fontScale, makeStyles, radii } from '@/theme';
import { useMyWinners } from './hooks';

const useStyles = makeStyles((t) => ({
  card: { backgroundColor: t.colors.surface, borderRadius: radii.lg, borderWidth: 1, borderColor: t.colors.surfaceBorder, padding: 14, gap: 10 },
  mine: { borderColor: t.colors.primary, backgroundColor: t.colors.successBg },
  row: { gap: 2 },
}));

/** Pure: only an http(s) link may be opened from an announcement. */
export function safeVideoUrl(u: string | null | undefined): string | null {
  return u && /^https?:\/\/\S+$/i.test(u) ? u : null;
}

/** Pure: what the winner's own line says about the award (credited to the wallet, or waiting for approval). */
export function awardLineKey(w: Pick<WinnerAnnouncementDto, 'is_me' | 'award_amount' | 'credited'>): 'winners.awardCredited' | 'winners.awardPending' | null {
  if (!w.is_me || !(Number(w.award_amount) > 0)) return null;
  return w.credited ? 'winners.awardCredited' : 'winners.awardPending';
}

/** Winners the branch announced in my schemes, newest first. The winner's own line is highlighted with the award and its state. Nothing is shown until something is announced. */
export function WinnersCard() {
  const { t } = useTranslation();
  const st = useStyles();
  const { data } = useMyWinners();
  const items = (data?.items ?? []).slice(0, 5);
  if (items.length === 0) return null;
  return (
    <View style={[st.card, items.some((w) => w.is_me) ? st.mine : null]} accessibilityLabel={t('winners.title')}>
      <Text size={fontScale.s14} weight={800}>{`🏆 ${t('winners.title')}`}</Text>
      {items.map((w) => {
        const line = awardLineKey(w);
        return (
          <View key={w.id} style={st.row}>
            <Text size={fontScale.s13} weight={w.is_me ? 800 : 700}>{w.is_me ? `${t('winners.youWon')}  ${w.winner_label}` : w.winner_label}</Text>
            <Text size={fontScale.s11} color="textMuted">
              {`${t('winners.announcedFor', { scheme: w.scheme_name, cycle: w.cycle_no })}${w.announced_at ? ` · ${formatDate(w.announced_at)}` : ''}`}
            </Text>
            {safeVideoUrl(w.video_url) ? (
              <Pressable accessibilityRole="link" accessibilityLabel={t('winners.watchVideo')} hitSlop={8} onPress={() => void Linking.openURL(safeVideoUrl(w.video_url) as string)}>
                <Text size={fontScale.s12} weight={700} color="primary">{`▶ ${t('winners.watchVideo')}`}</Text>
              </Pressable>
            ) : null}
            {line ? <Text size={fontScale.s12} weight={700} color={w.credited ? 'success' : 'textMuted'}>{t(line, { amount: formatRs(w.award_amount as number).replace(/^Rs\s?/, '') })}</Text> : null}
          </View>
        );
      })}
    </View>
  );
}
