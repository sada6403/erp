import React from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { WinnerAnnouncementDto } from '@contracts/winners';
import { Button } from '@/components/Button';
import { Text } from '@/components/Text';
import { formatRs } from '@/lib/money';
import { useWinSeen } from '@/store/winSeenStore';
import { radii, useTheme } from '@/theme';
import { useMyWinners } from './hooks';

/** Pure: the newest win of mine that this phone has not congratulated yet (the server sends only my own award on my own row). */
export function nextWin(items: WinnerAnnouncementDto[] | undefined, seen: string[]): WinnerAnnouncementDto | null {
  return (items ?? []).find((w) => w.is_me && !seen.includes(w.id)) ?? null;
}

/**
 * Mounted once for customers with Smart Buy. The moment the branch announces that I won, a full-screen "Congratulations, you won!" shows the scheme, the cycle and
 * the amount, once per win (remembered on the phone).
 */
export function WinWatcher() {
  const { t } = useTranslation();
  const theme = useTheme();
  const { data } = useMyWinners();
  const seen = useWinSeen();
  const win = nextWin(data?.items, seen.ids);
  if (!win) return null;
  const amount = win.award_amount != null && Number(win.award_amount) > 0 ? formatRs(win.award_amount).replace(/^Rs\s?/, '') : null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => seen.mark(win.id)} statusBarTranslucent>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.overlay, justifyContent: 'center', padding: 24 }]}>
        <View accessibilityViewIsModal style={{ backgroundColor: theme.colors.surface, borderRadius: radii.hero, padding: 24, alignItems: 'center', gap: 10 }}>
          <View style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: theme.colors.successBg, alignItems: 'center', justifyContent: 'center' }}>
            <Text size={44}>{'🏆'}</Text>
          </View>
          <Text size={22} weight={800} align="center" accessibilityRole="header">{t('winners.congratsTitle')}</Text>
          <Text size={15} color="textMuted" align="center">{t('winners.congratsScheme', { scheme: win.scheme_name, cycle: win.cycle_no })}</Text>
          {amount ? <Text size={26} weight={800} color="primary" align="center">{t('winners.congratsAmount', { amount })}</Text> : null}
          <Text size={13} color="textMuted" align="center" lineHeightRatio={1.4}>{t(win.credited ? 'winners.congratsNoteCredited' : 'winners.congratsNote')}</Text>
          <View style={{ alignSelf: 'stretch', marginTop: 8 }}>
            <Button label={t('winners.congratsOk')} variant="primaryBlock" fullWidth onPress={() => seen.mark(win.id)} />
          </View>
        </View>
      </View>
    </Modal>
  );
}
