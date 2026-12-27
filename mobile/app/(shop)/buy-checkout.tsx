import React, { useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useTheme, radii } from '@/theme';
import { Text } from '@/components/Text';
import { Button } from '@/components/Button';
import { Card, ErrorState, Field, Loading } from '@/components/ui';
import { Screen } from '@/components/Shell';
import { toQuoteItems, useCartStore } from '@/store/cartStore';
import { liveSession, useOnBehalfStore } from '@/store/onBehalfStore';
import { useUiStore } from '@/store/uiStore';
import { uuid } from '@/store/outboxStore';
import { formatQty, formatRs } from '@/lib/money';
import { errorMessage } from '@/lib/errors';
import { toAppError } from '@/api/client';
import { agentApi } from '@/api/endpoints';
import { WalletOtpBox, splitKey, walletCodeReady } from '@/features/shop/WalletOtpBox';
import { useProxyOrder, useProxyQuote } from '@/features/agent/hooks';
import { useServerActionGuard } from '@/features/common/hooks';

/** Step 2 of "Buy for customer": the order for the verified customer. Wallet pays for products only; the rest is cash on delivery. */
export default function BuyCheckoutScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const session = liveSession(useOnBehalfStore((s) => s.session));
  const end = useOnBehalfStore((s) => s.end);
  const lines = useCartStore((s) => s.lines);
  const showToast = useUiStore((s) => s.showToast);
  const guard = useServerActionGuard();
  const place = useProxyOrder(session?.member_id);
  const idemKey = useRef(uuid());
  const [useWallet, setUseWallet] = useState(false);
  const [walletText, setWalletText] = useState('');
  const [walletCode, setWalletCode] = useState('');
  const [otpBox, setOtpBox] = useState(0);
  const [otherAddress, setOtherAddress] = useState(false);
  const [line1, setLine1] = useState('');
  const [city, setCity] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');

  const items = toQuoteItems(lines);
  const req = session && lines.length ? { items } : null;
  const quote = useProxyQuote(session?.session_id, req, JSON.stringify(req));
  if (!session) return <Redirect href="/" />;
  if (lines.length === 0) return <Redirect href="/cart" />;

  const offer = quote.data?.wallet.eligible ? quote.data.wallet : null;
  const maxWallet = offer ? offer.max_usable : 0;
  const typed = Number(walletText.replace(/,/g, ''));
  const walletAmount = useWallet && offer ? Math.min(Math.max(0, Number.isFinite(typed) ? typed : 0), maxWallet) : 0;
  const total = quote.data?.total ?? 0;
  const addressOk = !otherAddress || (line1.trim().length >= 3 && city.trim().length >= 2 && phone.trim().length >= 7);

  const row = (label: string, value: string, bold = false) => (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6, gap: 8 }}>
      <Text size={12} weight={bold ? 800 : 400} color={bold ? undefined : 'textMuted'} style={{ flexShrink: 1 }}>{label}</Text>
      <Text size={12} weight={bold ? 800 : 400}>{value}</Text>
    </View>
  );
  const option = (active: boolean) => ({
    flexDirection: 'row' as const, gap: 10, padding: 12, borderRadius: radii.control, borderWidth: 1,
    borderColor: active ? theme.colors.primary : theme.colors.surfaceBorder, backgroundColor: active ? theme.colors.container : theme.colors.surface,
  });

  const submit = () =>
    guard(async () => {
      if (!quote.data || !quote.data.can_order || !addressOk) return;
      try {
        const order = await place.mutateAsync({
          sessionId: session.session_id,
          key: idemKey.current,
          body: {
            items, branch_id: quote.data.branch_id, expected_total: quote.data.total,
            wallet_amount: walletAmount > 0 ? walletAmount : undefined,
            wallet_otp: walletAmount > 0 ? walletCode : undefined,
            notes: notes.trim() || undefined,
            address: otherAddress ? { recipient_name: session.customer_name, phone: phone.trim(), line1: line1.trim(), city: city.trim() } : undefined,
          },
        });
        const memberId = session.member_id;
        void agentApi.proxyEnd(session.session_id).catch(() => undefined);
        end();
        showToast(t('buyFor.placed', { n: order.order_number, name: session.customer_name }));
        router.replace(`/members/${memberId}` as never);
      } catch (e) {
        const err = toAppError(e);
        if (err.code === 'PROXY_SESSION_INVALID') {
          const memberId = session.member_id;
          end();
          showToast(t('buyFor.expired'));
          router.replace(`/members/${memberId}` as never);
          return;
        }
        if (err.code === 'PRICE_CHANGED' || err.code === 'OUT_OF_STOCK' || err.code === 'WALLET_INSUFFICIENT') void quote.refetch();
        if (err.code === 'WALLET_OTP_EXPIRED' || err.code === 'WALLET_OTP_LOCKED') { setWalletCode(''); setOtpBox((n) => n + 1); }
        showToast(errorMessage(e, t));
      }
    });

  return (
    <Screen gap={0}>
      <Text size={16} weight={800} style={{ marginBottom: 4 }}>{t('buyFor.checkoutTitle')}</Text>
      <Text size={12} color="textMuted" style={{ marginBottom: 12 }}>{t('buyFor.deliverTo', { name: session.customer_name })}</Text>

      <Card style={{ marginBottom: 14 }}>
        {otherAddress ? (
          <>
            <Field label={t('buyFor.addrLine')} value={line1} onChangeText={(v) => { setLine1(v); idemKey.current = uuid(); }} />
            <Field label={t('buyFor.addrCity')} value={city} onChangeText={(v) => { setCity(v); idemKey.current = uuid(); }} />
            <Field label={t('buyFor.addrPhone')} value={phone} onChangeText={(v) => { setPhone(v); idemKey.current = uuid(); }} keyboardType="phone-pad" />
            <Button label={t('buyFor.useRecordAddress')} variant="link" onPress={() => { setOtherAddress(false); idemKey.current = uuid(); }} />
          </>
        ) : (
          <>
            <Text size={12} weight={700}>{session.address.recipient_name}</Text>
            <Text size={12} color="textMuted">{session.address.line1 || t('buyFor.noAddress')}</Text>
            {session.address.phone ? <Text size={12} color="textMuted">{session.address.phone}</Text> : null}
            <Button label={t('buyFor.otherAddress')} variant="link" onPress={() => { setOtherAddress(true); idemKey.current = uuid(); }} style={{ marginTop: 6 }} />
          </>
        )}
      </Card>

      {offer ? (
        <View style={{ marginBottom: 14, gap: 8 }}>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: useWallet }}
            onPress={() => { const next = !useWallet; setUseWallet(next); setWalletText(next ? String(maxWallet) : ''); idemKey.current = uuid(); }}
            style={option(useWallet)}
          >
            <View style={{ flex: 1 }}>
              <Text size={13} weight={700}>{t('buyFor.walletTitle', { amount: formatRs(offer.max_usable, { decimals: 2 }) })}</Text>
              <Text size={11} color="textMuted" style={{ marginTop: 2 }}>{t('buyFor.walletBody')}</Text>
            </View>
            <Text size={16}>{useWallet ? '☑' : '☐'}</Text>
          </Pressable>
          {useWallet ? (
            <Field label={t('buyFor.walletAmount')} value={walletText} keyboardType="decimal-pad" onChangeText={(v) => { setWalletText(v); idemKey.current = uuid(); }} />
          ) : null}
        </View>
      ) : null}
      {walletAmount > 0 ? <WalletOtpBox key={otpBox} forMember request={() => agentApi.proxyWalletOtp(session.session_id)} code={walletCode} onCode={setWalletCode} /> : null}

      <Field label={t('buyFor.notes')} value={notes} onChangeText={(v) => { setNotes(v); idemKey.current = uuid(); }} maxLength={300} />

      <Card padding={14} radius={radii.lg} style={{ marginBottom: 16 }}>
        {quote.isLoading ? (
          <Loading />
        ) : quote.isError || !quote.data ? (
          <ErrorState onRetry={() => quote.refetch()} />
        ) : (
          <>
            {quote.data.lines.filter((l) => l.issue).map((l) => (
              <Text key={`${l.product_id}:${l.variant_id}`} size={12} color="error" style={{ marginBottom: 4 }}>
                {`${l.name} × ${formatQty(l.quantity, l.unit)} — ${t(`checkout.issue.${l.issue}`)}`}
              </Text>
            ))}
            {row(t('checkout.sumSubtotal'), formatRs(quote.data.subtotal))}
            {row(t('checkout.sumDelivery'), formatRs(quote.data.delivery_fee))}
            {row(t('checkout.sumTotal'), formatRs(total), true)}
            {walletAmount > 0 ? row(t('buyFor.fromWallet'), `−${formatRs(walletAmount, { decimals: 2 })}`) : null}
            {row(t('buyFor.payOnDelivery'), formatRs(Math.max(0, total - walletAmount), { decimals: 2 }), true)}
            {walletAmount > 0 ? (
              <Text size={12} weight={700} color="success" style={{ marginTop: 2 }}>
                {t(splitKey(total - walletAmount), { wallet: formatRs(walletAmount, { decimals: 2 }), rest: formatRs(Math.max(0, total - walletAmount), { decimals: 2 }) })}
              </Text>
            ) : null}
          </>
        )}
      </Card>

      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button label={`← ${t('common.back')}`} variant="secondarySm" onPress={() => router.back()} />
        <Button
          label={`${t('buyFor.placeOrder')} ➔`}
          variant="checkout"
          loading={place.isPending}
          disabled={!quote.data || !quote.data.can_order || !addressOk || (walletAmount > 0 && !walletCodeReady(walletCode))}
          onPress={submit}
          style={{ flex: 1 }}
        />
      </View>
    </Screen>
  );
}
