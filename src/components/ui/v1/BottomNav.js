import { setForegroundInterval as setInterval, clearForegroundInterval as clearInterval } from '../../../utils/foregroundPolling';
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, AppState } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useV1Colors, useDriverCeramicColors } from '../../../theme/designV1';
import { useTheme } from '../../../utils/ThemeContext';
import { useAuth } from '../../../utils/AuthContext';
import { useI18n } from '../../../utils/useI18n';
import { subscribeChatRead } from '../../../utils/unreadEvents';
import { useUnreadNotifications } from '../../../utils/useUnreadNotifications';
import { clearAppIconBadge, refreshAppIconBadge } from '../../../utils/appBadge';
import { MAIN_TAB_NAMES, mainNavigationLabel } from '../../../utils/mainNavigation';

const UNREAD_POLL_MS = 12000;

// One contemporary outline/filled family keeps the bar visually coherent.
// Role-specific meanings remain explicit: cargo, trucks, routes, deals, border.
const ICONS = {
  Feed: 'home-variant-outline', Search: 'magnify', MyWork: 'plus',
  Deals: 'message-outline', Queue: 'map-marker-outline',
};

export default function BottomNav({ state, navigation }) {
  const colors = useV1Colors();
  const ceramic = useDriverCeramicColors();
  const { isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { session, hasToken } = useAuth();
  const { t, sp, lang } = useI18n();
  const role = ['driver', 'client'].includes(session?.user?.role) ? session.user.role : (state.routes[0]?.params?.role || 'client');
  const isDriver = role === 'driver';
  const activeRoute = state.routes[state.index];
  const shouldHideBorderGlobalNav = activeRoute?.name === 'Queue' && activeRoute.params?.hideBorderGlobalNav;
  // Owner-approved active state: one UrTruck green for both roles, with no
  // background pill. The filled icon, label and slim underline are the only
  // selected-state signals.
  const focusedColor = isDark ? (colors.success ?? '#63D69A') : '#168759';
  // Theme-aware inactive label: light resolves to the same #617067 the old
  // frozen designSystemV2 token carried; dark now resolves to the dark
  // textMuted instead of staying frozen light.
  const inactiveColor = isDriver ? ceramic.textMuted : colors.textMuted;

  const [dealsUnread, setDealsUnread] = useState(0);
  const pollTimer = useRef(null);
  const notifUnread = useUnreadNotifications(hasToken);

  useEffect(() => {
    if (!hasToken) {
      setDealsUnread(0);
      clearAppIconBadge();
      return undefined;
    }

    let active = true;
    setDealsUnread(0);
    const fetchUnread = async () => {
      if (!active || AppState.currentState !== 'active') return;
      try {
        const result = await refreshAppIconBadge();
        if (active && AppState.currentState === 'active' && result?.reason !== 'superseded' && Number.isFinite(result?.badge)) {
          setDealsUnread(result.badge);
        }
      } catch {
        // Keep the previous value on temporary network errors.
      }
    };

    fetchUnread();
    pollTimer.current = setInterval(fetchUnread, UNREAD_POLL_MS);
    const readSub = subscribeChatRead(fetchUnread);

    return () => {
      active = false;
      clearInterval(pollTimer.current);
      readSub?.();
    };
  }, [hasToken, session?.user?.id]);

  useEffect(() => {
    if (!hasToken || AppState.currentState !== 'active') return undefined;
    let active = true;
    refreshAppIconBadge().then((result) => {
      if (active && AppState.currentState === 'active' && result?.reason !== 'superseded' && Number.isFinite(result?.badge)) {
        setDealsUnread(result.badge);
      }
    });
    return () => { active = false; };
  }, [notifUnread, hasToken, session?.user?.id]);

  // Keep hooks above this conditional return. QueueScreenLazyV2 toggles the
  // parameter when opening booking details, the calendar, and reminders.
  if (shouldHideBorderGlobalNav) return null;

  const onPressTab = (route, isFocused) => {
    const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
    if (state.routes[state.index]?.key !== route.key && !event.defaultPrevented) navigation.navigate(route.name, route.params);
  };

  const bottomPad = Math.max(insets.bottom, 6);
  // Design v1 Commit 6: тёмная плашка — из токена палитры (DARK.bg #0F1512),
  // не графитовый хардкод #111827 из прежней темы. Светлая плашка —
  // colors.surface (тот же #FFFFFF; токен, а не хардкод, чтобы QA smoke
  // проверял именно рендер-поверхность).
  const barBg = isDriver ? ceramic.surface : (isDark ? colors.bg : colors.surface);
  const barBorder = isDriver ? ceramic.border : (isDark ? 'rgba(255,255,255,0.08)' : '#E5ECE8');

  return (
    <View style={[styles.wrap, { paddingBottom: bottomPad }]} pointerEvents="box-none" testID="bottom-nav">
      <View style={[styles.bar, { backgroundColor: barBg, borderColor: barBorder }]}>
        {MAIN_TAB_NAMES.map(name => state.routes.find(route => route.name === name)).filter(Boolean).map(route => {
          const current = state.routes[state.index];
          const isFocused = current?.name === 'Catalog' ? route.name === 'Feed' : current?.key === route.key;
          const iconName = ICONS[route.name] || 'circle-outline';
          const label = mainNavigationLabel(route.name, lang, t);
          const isPublish = route.name === 'MyWork';
          const iconColor = isFocused ? focusedColor : inactiveColor;
          const labelColor = isFocused ? focusedColor : inactiveColor;
          // One server-owned value drives the tab, native push payload and
          // launcher badge.  OEM launchers may reject the numeric icon write,
          // but the in-app number must remain canonical and visible.
          const tabBadgeCount = route.name === 'Deals' ? dealsUnread : 0;
          const showBadge = tabBadgeCount > 0;
          const badgeLabel = tabBadgeCount > 9 ? '9+' : String(tabBadgeCount);
          const badgeTestID = route.name === 'Chats' ? 'bottom-nav-chats-badge' : 'bottom-nav-deals-badge';

          return (
            <TouchableOpacity
              key={route.key}
              onPress={() => onPressTab(route, isFocused)}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityState={{ selected: isFocused }}
              accessibilityLabel={isPublish ? t(isDriver ? 'my_trips_title' : 'my_cargos_title') : showBadge ? `${label}, ${dealsUnread}` : label}
              testID={`bottom-nav-${route.name.toLowerCase()}`}
              style={[styles.cell, route.name === 'Deals' && { flex: 1.32 }]}
            >
              <View style={[styles.pill, isPublish && { height: 50 }]}>
                <View style={isPublish ? [styles.plusCircle, { backgroundColor: '#168759' }] : undefined}>
                  <MaterialCommunityIcons name={iconName} size={isPublish ? 30 : 25} color={isPublish ? '#FFFFFF' : iconColor} />
                </View>
                {showBadge ? (
                  <View style={[styles.iconBadge, { backgroundColor: isDriver ? ceramic.error : colors.error, borderColor: barBg }]} testID={badgeTestID}>
                    <Text style={styles.iconBadgeText}>{badgeLabel}</Text>
                  </View>
                ) : null}
              </View>
              {!isPublish && <Text
                style={[
                  styles.label,
                  isFocused ? styles.labelActive : styles.labelInactive,
                  { color: labelColor, fontSize: sp(11) },
                ]}
                numberOfLines={2}
                adjustsFontSizeToFit
              >
                {label}
              </Text>}
              <View
                testID={isFocused ? `bottom-nav-${route.name.toLowerCase()}-indicator` : undefined}
                style={[
                  styles.activeIndicator,
                  { backgroundColor: isFocused ? focusedColor : 'transparent' },
                ]}
              />
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const PILL_H = 34;
const LABEL_H = 13;

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 0, backgroundColor: 'transparent' },
  bar: {
    flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between',
    paddingHorizontal: 6, paddingTop: 5, paddingBottom: 4, borderRadius: 24, borderWidth: 1,
    shadowColor: 'transparent', shadowOpacity: 0, shadowRadius: 0, shadowOffset: { width: 0, height: 0 }, elevation: 0,
  },
  cell: {
    flex: 1, alignItems: 'center', justifyContent: 'flex-start', paddingHorizontal: 2,
    minHeight: PILL_H + LABEL_H + 9,
  },
  pill: {
    height: PILL_H, minWidth: 54, borderRadius: 999, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 12, shadowColor: 'transparent', shadowOpacity: 0, shadowRadius: 0, shadowOffset: { width: 0, height: 0 }, elevation: 0,
  },
  plusCircle: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
  label: {
    minHeight: LABEL_H, fontSize: 11, marginTop: 2,
    textAlign: 'center', includeFontPadding: false,
  },
  labelActive: { fontWeight: '800' },
  labelInactive: { fontWeight: '600' },
  activeIndicator: { width: 20, height: 3, borderRadius: 2, marginTop: 4 },
  iconBadge: {
    position: 'absolute', top: -4, right: 4, minWidth: 18, height: 18, borderRadius: 9,
    paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center', borderWidth: 2,
  },
  iconBadgeText: { color: '#FFFFFF', fontSize: 11, fontWeight: '900' },
});
