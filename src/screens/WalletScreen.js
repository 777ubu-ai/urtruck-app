import { setForegroundInterval as setInterval, clearForegroundInterval as clearInterval } from '../utils/foregroundPolling';
import React, { useState, useEffect } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useI18n } from '../utils/useI18n';
import { useTheme } from '../utils/ThemeContext';
import {v1Colors, useV1Colors} from '../theme/designV1';
import { useToast } from '../components/Toast';
import { getTransactions, subscribe } from '../utils/store';
import { fetchRates } from '../utils/exchangeRates';
import { useMountedRef } from '../hooks/useMountedRef';
import GradientText from '../components/GradientText';
import Feather from '@expo/vector-icons/Feather';
import CountryFlag from '../components/ui/v1/CountryFlag';

// Pilot currencies (Stage 5 / rev. 3): RUB / USD / KZT / CNY.
// Wallet display + FX widget reduced to the same set so the picker
// can't surface a currency that the publish flow no longer accepts.
const CURRENCIES = ['USD', 'CNY', 'KZT', 'RUB'];
const SYMBOLS = { USD: '$', CNY: '¥', KZT: '₸', RUB: '₽' };

const PAYMENT_METHODS = [
  { icon: '💳', name: 'Visa / MasterCard' },
  { icon: '📱', name: 'Kaspi · Payme · Click' },
  { icon: '💵', name: 'Cash via agent' },
];

const TYPE_ICONS = { deal_income: '💰', topup: '↑', contact_purchase: '👤', post_payment: '📦', unlimited_plan: '⭐' };

// FX widget shows USD → {KZT, CNY, RUB}. UZS removed in Stage 5.
const FX_PAIRS = ['KZT', 'CNY', 'RUB'];
const FX_FLAGS = { KZT: 'KZ', CNY: 'CN', RUB: 'RU' };

export default function WalletScreen({ route }) {
  const v1 = useV1Colors();
  const { role } = route.params || {};
  const accent = role === 'driver' ? '#168759' : '#FF8400';
  const { t, lang } = useI18n();
  const { theme } = useTheme();
  const { toast } = useToast();
  const [currency, setCurrency] = useState('USD');
  const [premium, setPremium] = useState(false);
  const [transactions, setTransactions] = useState(getTransactions());
  const [fx, setFx] = useState(null);
  const [fxLoading, setFxLoading] = useState(true);
  const mounted = useMountedRef();  // QA-аудит P1-8

  useEffect(() => {
    const unsub = subscribe(() => setTransactions(getTransactions()));
    return () => unsub();
  }, []);

  useEffect(() => {
    (async () => {
      const r = await fetchRates();
      if (!mounted.current) return;  // QA-аудит P1-8
      setFx(r);
      setFxLoading(false);
    })();
    // Обновление курсов раз в час
    const id = setInterval(async () => {
      const r = await fetchRates();
      if (!mounted.current) return;
      setFx(r);
    }, 60 * 60 * 1000);
    return () => clearInterval(id);
  }, []);

  const conv = (usd) => {
    if (!fx) return usd;
    if (currency === 'USD') return usd;
    const rate = fx.rates[currency] || 1;
    const v = usd * rate;
    if (currency === 'KZT' || currency === 'RUB') return Math.round(v).toLocaleString();
    if (Math.abs(v) >= 100) return v.toFixed(0);
    return v.toFixed(2);
  };

  const lastUpdate = fx ? new Date(fx.fetchedAt) : null;
  const updateStr = lastUpdate
    ? new Intl.DateTimeFormat(({ RU: 'ru-RU', KK: 'kk-KZ', EN: 'en-GB', ZH: 'zh-CN' })[lang] || 'en-GB', {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
    }).format(lastUpdate)
    : '—';

  return (
    <SafeAreaView style={[s.container, { backgroundColor: v1.bg }]} edges={['top']}>
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <GradientText style={s.title} colors={['#168759', '#16A34A']}>{t('wallet')}</GradientText>

        {/* Честная карточка: бесплатный пилот, без фейкового «∞» баланса и
            без кнопки-пустышки Premium (раньше $20/mo → просто тост). */}
        <View style={[s.balanceCard, { backgroundColor: theme.card, borderColor: accent + '30' }]}>
          <View style={[s.betaBadge, { flexDirection: 'row', alignItems: 'center', gap: 6 }]}>
            <Feather name="gift" size={14} color="#168759" />
            <Text style={s.betaBadgeText}>{t('wallet_beta_title')}</Text>
          </View>
          <Text style={[s.balanceNote, { color: theme.textMuted, marginTop: 10, textAlign: 'center', lineHeight: 19 }]}>
            {t('wallet_beta_desc')}
          </Text>
        </View>

        {/* 💱 Курсы валют (NEW — ниже Premium, выше способов оплаты) */}
        <View style={[s.section, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <View style={s.fxHeader}>
            <Text style={[s.sectionTitle, { color: theme.textMuted }]}>{t('fx_rates_title')}</Text>
            <Text style={[s.fxUpdate, { color: theme.textMuted }]}>
              {fxLoading ? '...' : `${t('wallet_fx_updated')} ${updateStr}`}
            </Text>
          </View>
          {fxLoading ? (
            <ActivityIndicator color={accent} style={{ padding: 16 }} />
          ) : fx?.rates ? (
            <View style={s.fxGrid}>
              {FX_PAIRS.map(code => {
                const rate = Number(fx.rates[code]);
                const formatted = code === 'KZT' || code === 'RUB'
                  ? Math.round(rate).toLocaleString()
                  : rate.toFixed(2);
                return (
                  <View key={code} style={[s.fxCard, { borderColor: theme.border }]}>
                    <CountryFlag code={FX_FLAGS[code]} width={22} />
                    <Text style={[s.fxPair, { color: theme.textMuted }]}>USD / {code}</Text>
                    <Text style={[s.fxRate, { color: theme.text }]}>{formatted}</Text>
                  </View>
                );
              })}
            </View>
          ) : (
            <Text style={[s.fxUnavailable, { color: theme.textMuted }]}>{t('fx_rates_unavailable')}</Text>
          )}
          {fx?.stale && (
            <Text style={[s.fxFallback, { color: theme.textMuted }]}>{t('fx_offline_cached')}</Text>
          )}
          {fx?.rates ? <Text style={[s.fxFallback, { color: theme.textMuted }]}>{fx.source === 'cache' ? t('wallet_fx_source_cache') : t('wallet_fx_source_live')}</Text> : null}
        </View>

        {/* Валюта отображения (перенесено под Курсы) */}
        <View style={[s.section, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <Text style={[s.sectionTitle, { color: theme.textMuted }]}>{t('currency')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {CURRENCIES.map(c => (
              <TouchableOpacity
                key={c}
                style={[s.currencyBtn, { backgroundColor: theme.bg, borderColor: theme.border }, currency === c && { backgroundColor: accent, borderColor: accent }]}
                onPress={() => setCurrency(c)}
              >
                <Text style={[s.currencyText, { color: theme.textSecondary }, currency === c && { color: role === 'driver' ? '#fff' : '#0C0A09' }]}>{SYMBOLS[c]} {c}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>

        {/* Способы оплаты */}
        <View style={[s.section, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <Text style={[s.sectionTitle, { color: theme.textMuted }]}>{t('paymentSoon')}</Text>
          {PAYMENT_METHODS.map((m, i) => (
            <View key={m.name} style={[s.payRow, i < PAYMENT_METHODS.length - 1 && { borderBottomWidth: 1, borderBottomColor: theme.border }]}>
              <Text style={s.payIcon}>{m.icon}</Text>
              <Text style={[s.payName, { color: theme.textSecondary }]}>{m.name === 'Cash via agent' ? t('wallet_cash_agent') : m.name}</Text>
              <Text style={[s.paySoon, { color: theme.textMuted }]}>{t('wallet_soon')}</Text>
            </View>
          ))}
        </View>

        {/* История транзакций */}
        {transactions.length > 0 && (
          <View style={[s.section, { backgroundColor: theme.card, borderColor: theme.border }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Feather name="bar-chart-2" size={14} color={theme.textMuted} />
              <Text style={[s.sectionTitle, { color: theme.textMuted }]}>{t('wallet_history')} ({transactions.length})</Text>
            </View>
            {transactions.map((tx, i) => (
              <View key={tx.id} style={[s.txRow, i < transactions.length - 1 && { borderBottomWidth: 1, borderBottomColor: theme.border }]}>
                <View style={[s.txIcon, { backgroundColor: tx.amount > 0 ? '#16875920' : '#EF444420' }]}>
                  <Text style={{ fontSize: 16 }}>{TYPE_ICONS[tx.type] || '·'}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[s.txDesc, { color: theme.text }]} numberOfLines={1}>{tx.desc}</Text>
                  <Text style={[s.txDate, { color: theme.textMuted }]}>{tx.date}</Text>
                </View>
                <Text style={[s.txAmount, { color: tx.amount > 0 ? '#168759' : '#EF4444' }]}>
                  {tx.amount > 0 ? '+' : ''}{SYMBOLS[currency]}{conv(Math.abs(tx.amount))}
                </Text>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  container: { flex: 1 },
  title: { fontSize: 22, fontWeight: '900', marginBottom: 14 },
  balanceCard: { borderRadius: 20, padding: 28, borderWidth: 1, alignItems: 'center', marginBottom: 14 },
  betaBadge: { backgroundColor: '#16875915', paddingHorizontal: 14, paddingVertical: 5, borderRadius: 12, marginBottom: 10 },
  betaBadgeText: { color: '#168759', fontSize: 12, fontWeight: '600' },
  balanceValue: { fontSize: 48, fontWeight: '900' },
  balanceNote: { fontSize: 12, marginTop: 4 },
  section: { borderRadius: 16, padding: 16, borderWidth: 1, marginBottom: 12 },
  sectionTitle: { fontSize: 11, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase' },
  currencyBtn: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10, borderWidth: 1, marginTop: 10 },
  currencyText: { fontSize: 12, fontWeight: '700' },
  premiumRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  premiumTitle: { fontSize: 16, fontWeight: '700' },
  premiumPrice: { fontSize: 11, marginTop: 2 },
  strike: { textDecorationLine: 'line-through' },
  premiumBtn: { borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10 },
  premiumBtnText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  fxHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  fxUpdate: { fontSize: 11, fontWeight: '600' },
  fxGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  fxCard: { width: '47%', flexGrow: 1, padding: 12, borderRadius: 12, borderWidth: 1, alignItems: 'center', gap: 4 },
  fxFlag: { fontSize: 22, marginBottom: 2 },
  fxPair: { fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
  fxRate: { fontSize: 18, fontWeight: '900', marginTop: 2 },
  fxFallback: { fontSize: 11, textAlign: 'center', marginTop: 10 },
  fxUnavailable: { fontSize: 13, fontWeight: '700', textAlign: 'center', paddingVertical: 18 },
  payRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
  payIcon: { fontSize: 20 },
  payName: { flex: 1, fontSize: 13 },
  paySoon: { fontSize: 11, fontWeight: '600' },
  txRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 },
  txIcon: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  txDesc: { fontSize: 13, fontWeight: '600' },
  txDate: { fontSize: 11, marginTop: 2 },
  txAmount: { fontSize: 14, fontWeight: '900' },
});
