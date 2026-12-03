import { withAdditionalLanguageTree, } from '../utils/additionalLocales.js';
import React, { useCallback, useState, useEffect, useRef } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, FlatList, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useToast } from '../components/Toast';
import { notificationsAPI } from '../utils/notificationsAPI';
import { notifyNotifRead } from '../utils/unreadEvents';
import { refreshAppIconBadge } from '../utils/appBadge';
import {v1Colors, useV1Colors, v1Radius, v1AccentFor} from '../theme/designV1';
import BrandBarWithShare from '../components/ui/v1/BrandBarWithShare';
import HeaderMenuButton from '../components/ui/v1/HeaderMenuButton';
import { useAuth } from '../utils/AuthContext';
import { useI18n } from '../utils/useI18n';
import { getLanguage } from '../utils/i18n';
import { useSafeRefresh } from '../hooks/useSafeRefresh';
import { localizeSystemMessage } from '../utils/places';
import { localizeExpiryNotification } from '../utils/expiryNotificationLocale';
import Feather from '@expo/vector-icons/Feather';

const NOTIF_LOCALE = { RU: 'ru-RU', KK: 'kk-KZ', ZH: 'zh-CN', EN: 'en-US' };
Object.assign(NOTIF_LOCALE, withAdditionalLanguageTree(NOTIF_LOCALE));
function formatNotifTime(raw) {
  if (!raw) return "";
  let str = String(raw).trim();
  if (
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(str) &&
    !/[zZ]|[+\-]\d{2}:?\d{2}$/.test(str)
  ) {
    str = str.replace(" ", "T") + "Z";
  }
  const d = new Date(str);
  if (isNaN(d.getTime())) return String(raw).slice(0, 16).replace("T", " ");
  const locale = NOTIF_LOCALE[getLanguage && getLanguage()] || "ru-RU";
  try {
    return d.toLocaleString(locale, {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(raw).slice(0, 16).replace("T", " ");
  }
}

function parseNotifUrl(url) {
  if (!url || typeof url !== 'string') return null;
  let cleaned = url.trim();
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      cleaned = `${parsed.pathname || ""}${parsed.search || ""}`;
    } else if (parsed.protocol === "urtruck:" || parsed.protocol === "com.urtruck.app:") {
      const hostPart = parsed.hostname ? `/${parsed.hostname}` : "";
      cleaned = `${hostPart}${parsed.pathname || ""}${parsed.search || ""}`;
    }
  } catch {
    // Relative notification path.
  }
  cleaned = cleaned.replace(/^\/+/, '');
  if (!cleaned) return null;
  const [pathPart, queryPart = ""] = cleaned.split("?");
  const segments = pathPart.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  const kind = segments[0].toLowerCase();
  const id = segments[1] || null;
  const params = {};
  if (queryPart) {
    for (const part of queryPart.split("&")) {
      if (!part) continue;
      const [rawK, rawV = ""] = part.split("=");
      if (!rawK) continue;
      try {
        params[decodeURIComponent(rawK)] = decodeURIComponent(rawV);
      } catch {
        params[rawK] = rawV;
      }
    }
  }
  return { kind, id, params };
}

export default function NotificationsScreen({ navigation }) {
  const { session } = useAuth();
  const role = session?.user?.role || 'client';
  const ownerId = session?.user?.id || null;
  const ownerRef = useRef(ownerId);
  const mountedRef = useRef(true);
  ownerRef.current = ownerId;
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const { t, lang } = useI18n();
  const v1 = useV1Colors();
  const s = React.useMemo(() => StyleSheet.create({
    titleRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 4, paddingBottom: 12 },
    titleHero: { color: v1.text, fontSize: 19, fontWeight: '700', letterSpacing: -0.2 },
    markAll: { fontSize: 12, fontWeight: '800' },
    card: {
      flexDirection: 'row', alignItems: 'flex-start', gap: 12,
      backgroundColor: v1.surface,
      borderColor: v1.border, borderWidth: 1,
      padding: 14, borderRadius: 10, marginBottom: 8,
      shadowColor: '#000', shadowOpacity: 0.04, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 1,
    },
    icon: { fontSize: 18, marginTop: 2 },
    title: { color: v1.text, fontSize: 14, marginBottom: 2 },
    body: { color: v1.textMuted, fontSize: 12, lineHeight: 17 },
    time: { color: v1.textDim, fontSize: 11, marginTop: 4 },
    dot: { width: 8, height: 8, borderRadius: 4, marginTop: 6 },
  }), [v1]);
  const { toast } = useToast();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const accent = v1AccentFor(role);

  const load = useCallback(async ({ showLoading = true } = {}) => {
    const loadOwner = ownerRef.current;
    if (!loadOwner) return;
    if (showLoading) setLoading(true);
    try {
      const [d, attention] = await Promise.all([
        notificationsAPI.list(50),
        notificationsAPI.attention().catch(() => null),
      ]);
      if (!mountedRef.current || ownerRef.current !== loadOwner) return;
      const all = Array.isArray(d?.notifications) ? d.notifications : [];
      // Bell is the canonical cross-product inbox. Bid, deal, tracking and
      // chat records are durable server notifications with their own deep
      // links, so hiding lifecycle records here made a delivered push
      // impossible to find or mark read in-app.
      const byId = new Map(all.map(item => [item.id, item]));
      for (const item of attention?.notifications || []) {
        if (!byId.has(item.id)) byId.set(item.id, { ...item, is_read: 0 });
      }
      setItems([...byId.values()].sort((a, b) => Number(!!a.is_read) - Number(!!b.is_read) || String(b.created_at || '').localeCompare(String(a.created_at || ''))));
    } catch {}
    if (showLoading && mountedRef.current && ownerRef.current === loadOwner) setLoading(false);
  }, []);

  const { refreshing, onRefresh } = useSafeRefresh(
    useCallback(() => load({ showLoading: false }), [load]),
  );

  useEffect(() => {
    setItems([]);
    load();
  }, [ownerId, load]);

  const markAllRead = async () => {
    const readOwner = ownerRef.current;
    if (!readOwner) return;
    try {
      await notificationsAPI.readAll();
    } catch {
      if (mountedRef.current && ownerRef.current === readOwner) toast(t('network_error'), 'error');
      return;
    }
    if (!mountedRef.current || ownerRef.current !== readOwner) return;
    notifyNotifRead();
    await refreshAppIconBadge();
    if (!mountedRef.current || ownerRef.current !== readOwner) return;
    toast(`✓ ${t("notif_all_read")}`, "success");
    load();
  };

  const handlePress = async (item) => {
    const readOwner = ownerRef.current;
    if (!readOwner) return;
    const isUnread = !item.is_read;
    if (isUnread) {
      try {
        await notificationsAPI.read(item.id);
      } catch {
        if (mountedRef.current && ownerRef.current === readOwner) toast(t('network_error'), 'error');
        return;
      }
      if (!mountedRef.current || ownerRef.current !== readOwner) return;
      setItems((prev) => prev.map((i) => i.id === item.id ? { ...i, is_read: 1 } : i));
      notifyNotifRead();
      await refreshAppIconBadge();
    }
    if (!mountedRef.current || ownerRef.current !== readOwner) return;
    const parsed = parseNotifUrl(item.url);
    if (!parsed) return;
    const { kind, id, params } = parsed;
    try {
      if (kind === "queue" && params.booking_id) {
        navigation.navigate("Main", { screen: "Queue", params: { role, borderBookingId: params.booking_id } });
      } else if ((kind === "cargos" || kind === "trips") && id && params.publication_expired === '1') {
        navigation.navigate("MyTripsList", { role, initialTab: 'archive', targetPublicationId: id });
      } else if (kind === "cargos" && id) {
        navigation.navigate("CargoDetail", { cargoId: id, bidId: params.bid || null, role });
      } else if (kind === "trips" && id) {
        navigation.navigate("TripDetail", { tripId: id, bidId: params.bid || null, role });
      } else if (kind === "deals" && !id) {
        navigation.navigate("Main", { screen: "Deals", params: { role } });
      } else if (kind === "deals" && id) {
        // Same fix as App.js's navigateFromUrl (this is a separate, in-app
        // copy of the same parser, for tapping a notification without a
        // native push/cold-start) — see that file for the full root-cause
        // comment. GPS tracking-request/approved/declined/stopped pushes
        // all set url=/deals/{id}?action=tracking; must not be dropped.
        navigation.navigate("Chat", { dealId: id, role, action: params.action || null });
      } else if ((kind === "chats" || kind === "chat") && id) {
        navigation.navigate("Chat", { roomId: id, role });
      } else if (kind === "driver" && id) {
        // Same fix as App.js's navigateFromUrl — kept in sync so an
        // in-app notification-list tap on a driver-share link behaves the
        // same as a native push/cold-start deep link.
        navigation.navigate("DriverDetail", { driver: { id, _server: true, _isDriver: true }, role });
      }
    } catch {}
  };

  const cleanNotifText = (s) => {
    if (!s || typeof s !== "string") return s;
    return s
      .replace(/^None предлагает/, t("notif_driver_offers"))
      .replace(/^None /, "")
      .replace(/^null предлагает/, t("notif_driver_offers"))
      .replace(/^null /, "");
  };

  const renderItem = ({ item }) => {
    const isUnread = !item.is_read;
    const localized = localizeExpiryNotification(item, lang);
    const cleanTitle = localizeSystemMessage(cleanNotifText(item.title), lang);
    const cleanBody = localizeSystemMessage(cleanNotifText(item.body), lang);
    const displayTitle = localized === item ? cleanTitle : localized.title;
    const displayBody = localized === item ? cleanBody : localized.body;
    return (
      <TouchableOpacity
        style={[s.card, isUnread && { borderColor: accent.main }]}
        onPress={() => handlePress(item)}
      >
        <Text style={s.icon}>{item.icon || "🔔"}</Text>
        <View style={{ flex: 1 }}>
          <Text style={[s.title, { fontWeight: isUnread ? "700" : "500" }]}>
            {displayTitle}
          </Text>
          {displayBody ? <Text style={s.body}>{displayBody}</Text> : null}
          <Text style={s.time}>{formatNotifTime(item.created_at)}</Text>
        </View>
        {isUnread && <View style={[s.dot, { backgroundColor: accent.main }]} />}
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={[{ flex: 1, backgroundColor: v1.bg }]} edges={['top']}>
      <BrandBarWithShare
        onBack={
          navigation.canGoBack?.() ? () => navigation.goBack() : undefined
        }
        accent={accent.main}
        rightSlot={<HeaderMenuButton navigation={navigation} role={role} testID="notifications-menu-btn" />}
      />
      <View style={s.titleRow}>
        <Text testID="notifications-title" style={s.titleHero}>{t('menu_notifications')}</Text>
        {items.some(i => !i.is_read) ? (
          <TouchableOpacity testID="notifications-mark-all" onPress={markAllRead}>
            <Text style={[s.markAll, { color: accent.main }]}>
              {t("notifications_mark_all_read")}
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>

      <FlatList
        data={items}
        keyExtractor={(i) => String(i.id)}
        renderItem={renderItem}
        contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={accent.main}
          />
        }
        ListEmptyComponent={
          !loading && !refreshing ? (
            <View style={{ alignItems: "center", paddingVertical: 60 }}>
              <Feather
                name="bell"
                size={48}
                color={v1.textMuted}
                style={{ marginBottom: 10 }}
              />
              <Text style={{ color: v1.textMuted }}>
                {t("notifications_empty")}
              </Text>
            </View>
          ) : null
        }
      />
    </SafeAreaView>
  );
}
