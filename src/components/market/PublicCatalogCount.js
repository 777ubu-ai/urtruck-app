import React, { useCallback, useState } from 'react';
import { AppState, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { API_BASE } from '../../config/env';
import { useI18n } from '../../utils/useI18n';
import { useTheme } from '../../utils/ThemeContext';
import { withAdditionalLanguages } from '../../utils/additionalLocales';

const COPY = withAdditionalLanguages({
  RU: { cargo: 'Весь публичный каталог грузов', trip: 'Весь публичный каталог рейсов', retry: 'Повторить', unavailable: 'недоступно' },
  KK: { cargo: 'Барлық ашық жүк каталогы', trip: 'Барлық ашық рейс каталогы', retry: 'Қайталау', unavailable: 'қолжетімсіз' },
  ZH: { cargo: '全部公开货源目录', trip: '全部公开行程目录', retry: '重试', unavailable: '不可用' },
  EN: { cargo: 'All public cargo listings', trip: 'All public trip listings', retry: 'Retry', unavailable: 'unavailable' },
});

// Снимок относится ко всему каталогу, независимо от фильтров и личных списков.
export default function PublicCatalogCount({ role, navigation, link = false }) {
  const { lang } = useI18n();
  const { theme } = useTheme();
  const copy = COPY[lang] || COPY.EN;
  const [snapshot, setSnapshot] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useFocusEffect(useCallback(() => {
    let active = true;
    let request = null;
    const refresh = async () => {
      if (!active || request || AppState.currentState === 'background') return;
      const controller = new AbortController();
      request = controller;
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(API_BASE + '/market/catalog-counts', { signal: controller.signal });
        const data = response.ok ? await response.json() : null;
        if (!active) return;
        if (!data || data.stale || !Number.isSafeInteger(data.counts?.cargo) || data.counts.cargo < 0
          || !Number.isSafeInteger(data.counts?.trip) || data.counts.trip < 0) throw new Error('count_unavailable');
        setSnapshot(data);
        setFailed(false);
      } catch {
        if (active) { setSnapshot(null); setFailed(true); }
      } finally {
        clearTimeout(timeout);
        if (request === controller) request = null;
      }
    };
    refresh();
    const timer = setInterval(refresh, 300000);
    const listener = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { active = false; request?.abort(); clearInterval(timer); listener.remove(); };
  }, [attempt]));
  const kind = role === 'driver' ? 'cargo' : 'trip';
  const value = snapshot?.counts?.[kind];
  const formatted = Number.isSafeInteger(value) ? String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') : failed ? copy.unavailable : '…';
  const label = copy[kind] + ' · ' + formatted;
  const content = <Text testID="public-catalog-count" accessibilityHint={snapshot?.as_of || undefined}
    style={{ color: theme.textMuted, fontSize: 12, paddingHorizontal: 16, paddingVertical: 5 }}>{label}</Text>;
  return <View>
    {link ? <TouchableOpacity accessibilityRole="button" onPress={() => navigation.navigate('Catalog', { role })}>{content}</TouchableOpacity> : content}
    {failed ? <TouchableOpacity accessibilityRole="button" onPress={() => setAttempt(n => n + 1)}>
      <Text style={{ color: theme.textMuted, paddingHorizontal: 16 }}>{copy.retry}</Text>
    </TouchableOpacity> : null}
  </View>;
}
