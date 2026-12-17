import { navigationLabels } from '../../../utils/navigationLabels';
import { usePublishRoute } from '../../../hooks/usePublishRoute';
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

const UNREAD_POLL_MS = 12000;

const ICONS = {
  Home: ['home-outline', 'home'],
  Search: ['magnify', 'magnify'],
  Publish: ['plus', 'plus'],
  Deals: ['message-text-outline', 'message-text'],
  Queue: ['map-marker-radius-outline', 'map-marker-radius'],
  Feed: ['view-list-outline', 'view-list'],
  MyWork: ['briefcase-outline', 'briefcase'],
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
  // Owner-approved active state: one UrTruck green for both roles, with no
  // background pill. The filled icon, label and slim underline are the only
  // selected-state signals.
  const focusedColor = isDark
    ? (colors.success ?? '#63D69A')
    : (colors.driver ?? '#168759');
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

  const home = state.routes.find(r => r.name === 'Home');
  const current = state.routes[state.index];
  const labels = navigationLabels(lang, isDriver);
  const publishRoute = usePublishRoute(navigation, role);
  const active = current.name === 'Home' && current.params?.search ? 'Search' : current.name;
  const buttons = home ? Object.keys(labels) : state.routes.map(r => r.name);
  const onPressTab = (name) => {
    if (name === 'Publish') {
      if (!navigation.isFocused()) return;
      if (isDriver) publishRoute();
      else navigation.navigate('CreateCargo', { role });
      return;
    }
    const target = name === 'Search' ? 'Home' : name;
    const route = state.routes.find(r => r.name === target);
    const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
    if (event.defaultPrevented) return;
    if (target === 'Home') navigation.navigate('Home', { role, search: name === 'Search' });
    else if (target !== current.name) navigation.navigate(target, route.params);
  };

  const bottomPad = Math.max(insets.bottom, 6);
  // Design v1 Commit 6: тёмная плашка — из токена палитры (DARK.bg #0F1512),
  // не графитовый хардкод #111827 из прежней темы. Светлая плашка —
  // colors.surface (тот же #FFFFFF; токен, а не хардкод, чтобы QA smoke
  // проверял именно рендер-поверхность).
  const barBg = isDriver ? ceramic.surface : (isDark ? colors.bg : colors.surface);
  const barBorder = isDriver ? ceramic.border : (isDark ? 'rgba(255,255,255,0.08)' : '#E5ECE8');

  return (
    <View style={[styles.wrap, { paddingBottom: bottomPad, paddingLeft: Math.max(6, insets.left), paddingRight: Math.max(6, insets.right) }]} pointerEvents="box-none" testID="bottom-nav">
      <View style={[styles.bar, { backgroundColor: barBg, borderColor: barBorder }]}>
        {buttons.map(name => {
          const isFocused = active === name;
          const iconName = ICONS[name][isFocused ? 1 : 0];
          const label = labels[name] || (name === 'Feed' ? t(isDriver ? 'tab_feed' : 'tab_feed_client')
            : t(isDriver ? 'tab_my_work_driver' : 'tab_my_work_client'));
          const iconColor = isFocused ? focusedColor : inactiveColor;
          const labelColor = isFocused ? focusedColor : inactiveColor;
          // One server-owned value drives the tab, native push payload and
          // launcher badge.  OEM launchers may reject the numeric icon write,
          // but the in-app number must remain canonical and visible.
          const tabBadgeCount = name === 'Deals' ? dealsUnread : 0;
          const showBadge = tabBadgeCount > 0;
          const badgeLabel = tabBadgeCount > 9 ? '9+' : String(tabBadgeCount);
          const badgeTestID = 'bottom-nav-deals-badge';

          return (
            <TouchableOpacity
              key={name}
              onPress={() => onPressTab(name)}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityState={{ selected: isFocused }}
              accessibilityLabel={showBadge ? label + ', ' + dealsUnread : label}
              testID={`bottom-nav-${name.toLowerCase()}`}
              style={styles.cell}
            >
              {name === 'Publish' ? (
                <View style={styles.publish}>
                  <MaterialCommunityIcons name="plus" size={32} color="#FFFFFF" />
                </View>
              ) : <>
              <View style={styles.pill}>
                <MaterialCommunityIcons name={iconName} size={23} color={iconColor} />
                {showBadge ? (
                  <View style={[styles.iconBadge, { backgroundColor: isDriver ? ceramic.error : colors.error, borderColor: barBg }]} testID={badgeTestID}>
                    <Text style={styles.iconBadgeText}>{badgeLabel}</Text>
                  </View>
                ) : null}
              </View>
              <Text
                style={[
                  styles.label,
                  isFocused ? styles.labelActive : styles.labelInactive,
                  { color: labelColor, fontSize: sp(label.length >= 9 ? 10 : 11) },
                ]}
                adjustsFontSizeToFit minimumFontScale={0.82} numberOfLines={2}
              >
                {label}
              </Text>
              <View
                testID={isFocused ? `bottom-nav-${name.toLowerCase()}-indicator` : undefined}
                style={[
                  styles.activeIndicator,
                  { backgroundColor: isFocused ? focusedColor : 'transparent' },
                ]}
              />
              </>}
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
  wrap: { paddingTop: 4, backgroundColor: 'transparent' },
  bar: {
    flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between',
    paddingHorizontal: 6, paddingTop: 5, paddingBottom: 4, borderRadius: 24, borderWidth: 1,
    shadowColor: 'transparent', shadowOpacity: 0, shadowRadius: 0, shadowOffset: { width: 0, height: 0 }, elevation: 0,
  },
  cell: {
    flex: 1, alignItems: 'center', justifyContent: 'flex-start', paddingHorizontal: 2,
    minHeight: PILL_H + LABEL_H + 9,
  },
  publish: { height: 48, width: 48, marginTop: 4, borderRadius: 24, backgroundColor: "#168759", alignItems: "center", justifyContent: "center" },
  pill: {
    height: PILL_H, minWidth: 54, borderRadius: 999, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 12, shadowColor: 'transparent', shadowOpacity: 0, shadowRadius: 0, shadowOffset: { width: 0, height: 0 }, elevation: 0,
  },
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
